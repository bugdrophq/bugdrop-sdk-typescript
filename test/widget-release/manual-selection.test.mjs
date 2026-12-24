import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { stableWidgetAlias } from '../../scripts/widget-release/receipt.mjs';
import { publishedPin, repository } from './offline-package.mjs';
import { rehearse, scenario } from './selection-fixture.mjs';

test('automatic SDK workflow triggers have no repository or PR write permission', async () => {
  const directory = join(repository, '.github/workflows');
  for (const file of await readdir(directory)) {
    if (!/\.ya?ml$/.test(file)) continue;
    const workflow = parse(await readFile(join(directory, file), 'utf8'));
    if (Object.keys(workflow.on).every((event) => event === 'workflow_dispatch')) continue;
    for (const job of Object.values(workflow.jobs)) {
      const permissions = job.permissions ?? workflow.permissions;
      assert.ok(permissions && typeof permissions === 'object', file);
      for (const key of ['contents', 'pull-requests']) {
        assert.ok([undefined, 'read', 'none'].includes(permissions[key]), file);
      }
    }
  }
});

test('canonical B can be rehearsed manually while the installed default stays A', async () => {
  const input = scenario();
  const before = structuredClone(input);
  assert.deepEqual(await rehearse(input), {
    kind: 'offline-rehearsal',
    previousPin: publishedPin,
    proposedPin: input.release.widgetDigest,
  });
  assert.deepEqual(input, before);
});

test('neither a good release nor a faulty release selects a widget automatically', async () => {
  for (const event of ['release', 'schedule', 'push', 'repository_dispatch', 'workflow_run']) {
    for (const bytes of ['canonical B', 'faulty C']) {
      const input = scenario();
      input.request.event = event;
      input.hostBytes = bytes;
      await assert.rejects(rehearse(input), /manual SDK dispatch/);
      assert.equal(input.current.pin, publishedPin);
    }
  }
});

const refusals = [
  ['missing selection', { request: null }, /manual SDK dispatch/],
  ['wrong ref', { request: { ref: 'refs/heads/other' } }, /manual SDK dispatch/],
  ['wrong old pin', { request: { previousPin: 'b'.repeat(64) } }, /manual SDK dispatch/],
  ['wrong digest', { request: { digest: 'c'.repeat(64) } }, /manual SDK dispatch/],
  ['wrong version', { request: { version: 'latest' } }, /manual SDK dispatch/],
  ['stale main', { current: { base: 'c'.repeat(40) } }, /Stale or competing/],
  ['pin already moved', { current: { pin: 'd'.repeat(64) } }, /Stale or competing/],
  ['concurrent proposal', { current: { pending: true } }, /Stale or competing/],
  ['canceled approval', { approval: { active: false } }, /Invalid selection approval/],
  ['wrong approval', { approval: { id: 'c'.repeat(64) } }, /Invalid selection approval/],
  ['expired approval', { approval: { expires: scenario().clock } }, /Invalid selection approval/],
  ['missing approval', { approval: null }, /Invalid selection approval/],
  ['missing release', { release: null }, /Widget evidence/],
  [
    'expired release',
    { clock: scenario().release.expires, approval: { expires: scenario().clock + 900 } },
    /Expired Widget evidence/,
  ],
  ['unverified checks', { release: { checks: [] } }, /Widget evidence/],
  ['failed release', { release: { success: false } }, /Widget evidence/],
  ['missing cleanup', { release: { cleanup: false } }, /Widget evidence/],
  ['scope swap', { release: { scope: 'sdk-adoption' } }, /Widget evidence/],
  ['wrong source', { provenance: { sha: 'c'.repeat(40) } }, /canonical provenance/],
  ['legacy split build', { provenance: { canonical: false } }, /canonical provenance/],
  ['missing provenance', { provenance: null }, /canonical provenance/],
  ['preview deployment', { receipt: { deployment: 'preview-only' } }, /Wrong deployment/],
  ['changed release', { releaseBytes: 'faulty C' }, /Released bytes changed/],
  ['different bytes under fixed URL', { hostBytes: 'faulty C' }, /SHA-256 mismatch/],
  ['floating alias', { receipt: { url: stableWidgetAlias } }, /approved URL/],
  ['wrong host version', { receipt: { version: '1.2.4' } }, /Wrong hosted version/],
  ['stale receipt', { receipt: { verifiedAt: '2000-01-01T00:00:00.000Z' } }, /Stale or future/],
  ['future receipt', { receipt: { verifiedAt: '2099-01-01T00:00:00.000Z' } }, /Stale or future/],
  ['no digest diff', { edits: [] }, /Unexpected pin diff/],
  ['extra edit', { edits: [...scenario().edits, { path: 'package.json' }] }, /Unexpected pin diff/],
  [
    'arbitrary loader edit',
    { edits: [{ ...scenario().edits[0], after: 'unrelated' }] },
    /Unexpected pin diff/,
  ],
];

for (const [name, changes, reason] of refusals) {
  test(`offline selection refuses ${name}`, async () => {
    const input = scenario();
    for (const [key, value] of Object.entries(changes)) {
      input[key] =
        value && typeof value === 'object' && !Array.isArray(value)
          ? { ...input[key], ...value }
          : value;
    }
    await assert.rejects(rehearse(input), reason);
  });
}
