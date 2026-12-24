import assert from 'node:assert/strict';
import { readVerifiedScript, sha256 } from '../../scripts/integration/verified-script.mjs';
import { validateWidgetReleaseReceipt } from '../../scripts/widget-release/receipt.mjs';
import {
  verifyCanonical,
  selectedFiles,
  verifySelection,
} from '../../scripts/widget-release/selection.mjs';
import { publishedPin } from './offline-package.mjs';

// Synthetic observations only. No workflow input, signer, patch writer or live host.
const now = Date.parse('2026-01-01T00:05:00.000Z') / 1000;
const base = 'a'.repeat(40);
const loader = 'packages/browser/src/loader.ts';
const url = (digest) => `https://widget.bugdrop.dev/widget.managed.${digest}.js`;
const reviewed = {
  version: 1,
  scope: 'classic-widget',
  widgetSha: 'b'.repeat(40),
  widgetVersion: '1.2.3',
  widgetDigest: sha256('canonical B'),
  approval: sha256('fixture release approval'),
  run: sha256('fixture release run'),
  issued: now - 300,
  expires: now + 600,
  cleanup: true,
  success: true,
  supported: ['0.3.0'],
  checks: ['widget-ci', 'preview', 'issue-readback', 'retention'],
};
const selectionId = sha256('fixture manual SDK selection');
const dispatch = {
  event: 'workflow_dispatch',
  ref: 'refs/heads/main',
  base,
  previousPin: publishedPin,
  version: reviewed.widgetVersion,
  digest: reviewed.widgetDigest,
  run: '123',
};
const edits = [{ path: loader, before: url(publishedPin), after: url(reviewed.widgetDigest) }];

export function scenario() {
  return {
    request: structuredClone(dispatch),
    release: structuredClone(reviewed),
    approval: { active: true, expires: now + 300, id: selectionId },
    current: { base, pin: publishedPin, pending: false },
    clock: now,
    provenance: { canonical: true, sha: reviewed.widgetSha, version: reviewed.widgetVersion },
    releaseBytes: 'canonical B',
    hostBytes: 'canonical B',
    receipt: {
      url: url(reviewed.widgetDigest),
      sha256: reviewed.widgetDigest,
      deployment: 'fixture-immutable',
      version: reviewed.widgetVersion,
      verifiedAt: new Date((now - 60) * 1000).toISOString(),
    },
    edits: structuredClone(edits),
  };
}

// A release receipt alone does not convey permission to select or publish.
export async function rehearse(input) {
  const { request, current, approval, release, provenance, clock } = input;
  assert.deepEqual(request, dispatch, 'Expected the exact manual SDK dispatch');
  assert.deepEqual(
    current,
    { base, pin: publishedPin, pending: false },
    'Stale or competing proposal'
  );
  assert.ok(
    approval?.active === true &&
      approval.id === selectionId &&
      Number.isSafeInteger(approval.expires) &&
      clock < approval.expires,
    'Invalid selection approval'
  );
  assert.deepEqual(release, reviewed, 'Wrong or incomplete Widget evidence');
  assert.ok(release.issued <= clock && clock < release.expires, 'Expired Widget evidence');
  assert.deepEqual(
    provenance,
    { canonical: true, sha: release.widgetSha, version: release.widgetVersion },
    'Missing canonical provenance'
  );
  assert.equal(sha256(input.releaseBytes), request.digest, 'Released bytes changed');
  const host = validateWidgetReleaseReceipt(input.receipt, request.digest);
  assert.equal(host.version, request.version, 'Wrong hosted version');
  assert.equal(host.deployment, 'fixture-immutable', 'Wrong deployment');
  const verified = Date.parse(host.verifiedAt) / 1000;
  assert.ok(release.issued <= verified && verified <= clock, 'Stale or future host receipt');
  await readVerifiedScript(
    {
      request: () => ({ method: () => 'GET', url: () => host.url }),
      fetch: async () => ({
        status: () => 200,
        url: () => host.url,
        body: async () => Buffer.from(input.hostBytes),
      }),
    },
    host
  );
  verifyCanonical(
    request,
    {
      protocol: 'release-plan/v2',
      repository: 'bugdrophq/bugdrop',
      tag: 'v' + provenance.version,
      targetSha: provenance.sha,
    },
    input.releaseBytes,
    input.hostBytes,
    provenance.canonical
  );
  const grant = {
    ...approval,
    request,
    issued: release.issued,
    host,
    historicalPathsUnchanged: true,
    routesUnchanged: true,
  };
  const source = `const DEFAULT_WIDGET_URL = '${url(current.pin)}';`;
  const files = selectedFiles(source, request, grant, clock);
  verifySelection(source, files, grant, clock);
  assert.deepEqual(input.edits, edits, 'Unexpected pin diff');
  assert.equal(files[loader], source.replace(input.edits[0].before, input.edits[0].after));
  return { kind: 'offline-rehearsal', previousPin: current.pin, proposedPin: request.digest };
}
