import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parse } from 'yaml';
test('manual selection and publication are separate and fail closed', async () => {
  const workflow = async (name) =>
    parse(await readFile('.github/workflows/' + name + '.yml', 'utf8'));
  const publish = await workflow('npm-release');
  const steps = publish.jobs.publish.steps;
  const check = steps.findIndex((step) => step.run?.includes('scripts/release-gate.mjs'));
  assert.ok(check >= 0, 'Missing protected release gate');
  assert.equal(
    check,
    steps.findIndex((step) => step.run?.includes('npm@11.19.1 publish'))
  );
  const select = await workflow('select-widget');
  assert.deepEqual(Object.keys(select.on), ['workflow_dispatch']);
  assert.equal(select.on.workflow_dispatch.inputs.prepare_patch.default, false);
  assert.deepEqual(select.permissions, {});
  assert.deepEqual(select.jobs.verify.permissions, { contents: 'read', 'pull-requests': 'read' });
  assert.doesNotMatch(JSON.stringify(select), /git push|npm publish|gh pr create|id-token/);
});

import { generateKeyPairSync, sign } from 'node:crypto';
import { sha256 } from '../../scripts/integration/verified-script.mjs';
import { classify, inspectArchive } from '../../scripts/widget-release/classify.mjs';
import { verifyQualification } from '../../scripts/widget-release/qualification.mjs';
import {
  loader,
  audit,
  immutable,
  protectedAuthority,
  selectedFiles,
  verifyCanonical,
  verifySelection,
  pin,
} from '../../scripts/widget-release/selection.mjs';
import { installConsumer } from '../../scripts/integration/packed-consumer.mjs';
import { repository, publishedPin, candidatePin } from './offline-package.mjs';

const clock = 1700000000;
const sdkSha = 'c'.repeat(40);
const widgetSha = 'd'.repeat(40);
const version = '1.2.3';
const bytes = Buffer.from('canonical fixture');
const digest = sha256(bytes);
const request = {
  event: 'workflow_dispatch',
  ref: 'refs/heads/main',
  base: sdkSha,
  run: '123',
  version,
  digest,
  previousPin: publishedPin,
};
function approved(request) {
  return {
    request,
    active: true,
    id: sha256('approval'),
    issued: clock,
    expires: clock + 900,
    historicalPathsUnchanged: true,
    routesUnchanged: true,
    host: {
      url: immutable(request.digest),
      sha256: request.digest,
      deployment: 'immutable',
      version: request.version,
      verifiedAt: new Date(clock * 1000).toISOString(),
    },
  };
}
test('only the exact manually selected patch and fresh independent approval can pass', async () => {
  const source = `const DEFAULT_WIDGET_URL = '${immutable(publishedPin)}';`;
  const plan = {
    protocol: 'release-plan/v2',
    repository: 'bugdrophq/bugdrop',
    targetSha: widgetSha,
    tag: 'v' + version,
  };
  verifyCanonical(request, plan, bytes, bytes, true);
  assert.throws(() => verifyCanonical(request, plan, bytes, bytes, false), /canonical/);
  assert.throws(
    () => verifyCanonical(request, plan, bytes, Buffer.from('C'), true),
    /Hosted bytes/
  );
  const approval = approved(request);
  const files = selectedFiles(source, request, approval, clock);
  assert.equal(pin(files[loader]), digest);
  verifySelection(source, files, approval, clock);
  for (const event of ['push', 'release', 'schedule', 'repository_dispatch'])
    assert.throws(() => selectedFiles(source, { ...request, event }, approval, clock), /manual/);
  for (const offset of [-1, 1]) {
    const host = { ...approval.host, verifiedAt: new Date((clock + offset) * 1000).toISOString() };
    assert.throws(
      () => verifySelection(source, files, { ...approval, host }, clock),
      /Stale or future host receipt/
    );
  }
  for (const mutation of [
    { active: false },
    { expires: clock },
    { request: { ...request, base: widgetSha } },
    { historicalPathsUnchanged: false },
    { routesUnchanged: false },
    { host: { ...approval.host, url: 'https://widget.bugdrop.dev/widget.js' } },
  ]) {
    assert.throws(() => verifySelection(source, files, { ...approval, ...mutation }, clock));
  }
  for (const change of [
    { [loader]: source },
    { [loader]: files[loader] + '// edit' },
    { [audit]: '{}' },
    { other: 'file' },
  ])
    assert.throws(() => verifySelection(source, { ...files, ...change }, approval, clock));
  // A corrective selection must start a fresh dispatch against the new base.
  const rollback = {
    ...request,
    base: widgetSha,
    run: '124',
    digest: publishedPin,
    previousPin: digest,
    version: '1.2.2',
  };
  assert.throws(() => selectedFiles(files[loader], rollback, approval, clock));
  assert.equal(selectedFiles(files[loader], rollback, approved(rollback), clock)[loader], source);
  assert.throws(protectedAuthority, /not provisioned/);
});

test('classifies packed and cumulative changes even under a fixed default', async (t) => {
  const current = await installConsumer(repository);
  t.after(() => current.close());
  const packed = inspectArchive(current.browserArchive);
  assert.equal(packed.pin, candidatePin);
  assert.equal(classify(packed, packed, ['README.md']), 'integration');
  for (const path of ['package-lock.json', 'packages/browser/src/loader.ts', 'unknown'])
    assert.equal(classify(packed, packed, [path, 'README.md']), 'delivery');
  assert.equal(classify(packed, { ...packed, pin: digest }, []), 'selection');
  assert.equal(
    classify(packed, { ...packed, files: { ...packed.files, 'package/dist/index.js': digest } }, [
      'README.md',
    ]),
    'delivery'
  );
});

test('Widget v1 signed scope is bound to the exact release and current protected observations', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ type: 'spki', format: 'der' });
  const trust = {
    controller: 'web/main/qualification-v1',
    publicKey: key,
    fingerprint: sha256(key),
  };
  const observed = {
    issued: clock,
    expires: clock + 900,
    approval: sha256('approval'),
    run: sha256('run'),
    widgetVersion: version,
    widgetSha,
    privateCommitment: sha256('private'),
    supported: ['0.3.0'],
  };
  const seal = (obj) => {
    const body = Buffer.from(JSON.stringify(obj, Object.keys(obj).sort())).toString('base64url');
    return body + '.' + sign(null, Buffer.from(body), privateKey).toString('base64url');
  };
  for (const adoption of [true, false]) {
    const candidate = {
      sdkSha,
      sdkVersion: '0.3.0',
      widgetDigest: digest,
      previousPin: adoption ? publishedPin : digest,
      change: adoption ? 'selection' : 'delivery',
      archiveDigest: sha256('archive'),
    };
    const record = {
      ...candidate,
      ...observed,
      scope: adoption ? 'sdk-adoption' : 'sdk-package',
      version: 1,
      success: true,
      cleanup: true,
      environment: 'isolated-preview',
      controller: trust.controller,
      checks: [
        'sdk-ci',
        'packed-default',
        ...(adoption ? ['previous-default', 'selection'] : []),
        'paired',
        'delivery',
        'readback',
        'shutdown',
      ],
    };
    const proof = seal(record);
    verifyQualification(proof, candidate, observed, trust, clock);
    for (const change of [
      { scope: 'managed-deployment' },
      { scope: 'classic-widget' },
      { success: false },
      { cleanup: false },
      { checks: [] },
      { archiveDigest: publishedPin },
      { approval: digest },
      { environment: 'preview-rehearsal' },
    ])
      assert.throws(
        () =>
          verifyQualification(seal({ ...record, ...change }), candidate, observed, trust, clock),
        /mismatch/
      );
    assert.throws(() => verifyQualification(proof, candidate, observed, trust, observed.expires));
    assert.throws(() =>
      verifyQualification(proof, candidate, observed, { ...trust, fingerprint: digest }, clock)
    );
    assert.throws(
      () =>
        verifyQualification(
          proof.split('.')[0] + '.' + Buffer.alloc(64).toString('base64url'),
          candidate,
          observed,
          trust,
          clock
        ),
      /Invalid qualification/
    );
  }
});
test('manual selection requires an actual immutable response directive', async () => {
  const { verifyHostHeaders } = await import('../../scripts/widget-release/selection.mjs');
  const headers = (cache) =>
    new Headers({
      'Content-Type': 'application/javascript; charset=UTF-8',
      'Cache-Control': cache,
    });
  verifyHostHeaders(headers('public, max-age=31536000, IMMUTABLE'));
  for (const value of [
    'public, x-immutable=false',
    'private="immutable", no-store',
    'private="foo,immutable,bar"',
    'public, immutable=true',
    'no-store',
    'no-store, immutable',
    'no-cache, max-age=3600, immutable',
    'public, max-age=0, immutable',
    'public, max-age=1, max-age=0, immutable',
    'public, s-maxage=0, max-age=3600, immutable',
  ])
    assert.throws(() => verifyHostHeaders(headers(value)));
  assert.throws(() =>
    verifyHostHeaders(new Headers({ 'cache-control': 'immutable', 'content-type': 'text/html' }))
  );
});

test('CI builds the release fixture before managed tests populate the Widget checkout', async () => {
  const { jobs } = parse(await readFile('.github/workflows/ci.yml', 'utf8'));
  const commands = jobs.test.steps.flatMap((step) =>
    (step.run ?? '')
      .split('\n')
      .map((command) => ({ directory: step['working-directory'], command: command.trim() }))
  );
  const managed = commands.findIndex(({ command }) => command === 'npm run test:widget:managed');
  assert.ok(managed >= 0, 'Missing managed suite');
  const checkout = commands[managed].directory;
  assert.equal(checkout, '.widget-parity');
  const install = commands.findIndex(
    ({ command, directory }) => directory === checkout && command.startsWith('npm ci ')
  );
  const release = commands.findIndex(({ command }) =>
    command.includes('node scripts/build-widget.js --mode release')
  );
  assert.ok(
    install >= 0 && install < release && release < managed,
    'Build release bytes after locked install and before development outputs'
  );
  const paired = commands.findIndex(
    ({ command }) =>
      command.startsWith('node scripts/paired-sdk.mjs ') &&
      command.includes('$RUNNER_TEMP/widget-release/widget.js')
  );
  assert.ok(managed < paired, 'Run the paired suite on those isolated bytes');
});
