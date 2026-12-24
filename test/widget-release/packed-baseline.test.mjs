import { rebuild } from '../../scripts/widget-release/version.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { checkBrowserTypes } from '../../scripts/integration/browser-types.mjs';
import { installConsumer, readFixtures } from '../../scripts/integration/packed-consumer.mjs';
import { checkRuntimeExports } from '../../scripts/integration/runtime-exports.mjs';
import { baseline, inventory, baselinePin, repack, repository } from './offline-package.mjs';

const fixtures = await readFixtures(repository);
const { bound } = fixtures['submission-binding'];
const { methods } = fixtures['widget-public-api'];

async function probe(consumer, optIn, cjs) {
  const name = optIn ? '@bugdrophq/bugdrop/opt-in' : '@bugdrophq/bugdrop';
  const member = optIn ? 'BugDropOptIn' : 'BugDrop';
  const contents = cjs
    ? `window.Client = require('${name}').${member};`
    : `import { ${member} } from '${name}'; window.Client = ${member};`;
  const { outputFiles } = await build({
    stdin: { contents, resolveDir: consumer.directory },
    bundle: true,
    platform: 'browser',
    write: false,
  });
  const { window } = new JSDOM('', { url: 'https://fixture.invalid', runScripts: 'outside-only' });
  try {
    const requests = [];
    window.fetch =
      window.navigator.sendBeacon =
      window.XMLHttpRequest.prototype.send =
        (...args) => requests.push(args);
    window.eval(outputFiles[0].text);
    const calls = [];
    const options = {
      applicationId: 'app_fixture',
      [optIn ? 'tokenProviderWithMetadata' : 'tokenProvider'](...args) {
        calls.push(args);
        throw new Error('fixture refusal');
      },
    };
    window.BugDrop = {};
    assert.throws(() => window.Client.init(options), /already installed/);
    delete window.BugDrop;
    const failed = window.Client.init(options);
    const blocked = window.document.querySelector('script');
    const provider = blocked.dataset.authTokenProvider;
    blocked.dispatchEvent(new window.Event('error'));
    await assert.rejects(failed.ready, /Unable to load/);
    assert.equal(window[provider], undefined);
    assert.equal(blocked.isConnected, false);

    const controller = window.Client.init(options);
    assert.equal(window.Client.init(options), controller);
    const [script] = window.document.scripts;
    assert.equal(window.document.scripts.length, 1);
    assert.equal(script.src, `https://widget.bugdrop.dev/widget.managed.${baselinePin}.js`);
    assert.equal(script.dataset.contractVersion, '1');
    assert.equal(script.dataset.sdkVersion, consumer.versions.browser);
    assert.equal(script.dataset.applicationId, options.applicationId);
    const forwarded = [];
    window.BugDrop = Object.fromEntries(
      methods.map((method) => [
        method,
        (...args) => {
          forwarded.push([method, ...args]);
          return method === 'isOpen';
        },
      ])
    );
    const opened = controller.open();
    blocked.dispatchEvent(new window.Event('load'));
    window.dispatchEvent(new window.Event('bugdrop:ready'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(forwarded, []);
    script.dispatchEvent(new window.Event('load'));
    await controller.ready;
    assert.equal(await opened, undefined);
    assert.equal(await controller.isOpen(), true);
    assert.equal(await controller.isButtonVisible(), false);
    assert.equal(await controller.setTheme('dark'), undefined);
    assert.equal(await controller.hide(), undefined);
    assert.equal(await controller.show(), undefined);
    assert.equal(await controller.close(), undefined);
    assert.deepEqual(forwarded, [
      ['open'],
      ['isOpen'],
      ['isButtonVisible'],
      ['setTheme', 'dark'],
      ['hide'],
      ['show'],
      ['close'],
    ]);
    assert.equal(calls.length, 0);
    const authorize = window[script.dataset.authTokenProvider];
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(authorize(bound), /Unable to authorize/);
    }
    assert.equal(calls.length, optIn ? 1 : 2);
    for (const args of calls) {
      const metadata = { metadataVersion: 1, browserSdkVersion: consumer.versions.browser };
      assert.deepEqual(structuredClone(args), optIn ? [bound, metadata] : [bound]);
      if (optIn) assert.ok(Object.isFrozen(args[1]));
    }
    assert.deepEqual(requests, []);
  } finally {
    window.close();
  }
}

test('packed V1 defaults, provider attempts and six public entry points', async (t) => {
  const consumer = await baseline(t);
  checkRuntimeExports(consumer.directory);
  await checkBrowserTypes(consumer.directory, repository);
  for (const optIn of [false, true]) {
    for (const cjs of [false, true]) {
      await t.test(`${optIn ? 'opt-in' : 'root'} ${cjs ? 'CJS' : 'ESM'}`, () =>
        probe(consumer, optIn, cjs)
      );
    }
  }
  if (process.env.BUGDROP_BASELINE_030_TARBALL) {
    const local = await installConsumer(repository);
    t.after(() => local.close());
    // Server bundles include the SDK version. Compare the same source at
    // the historical version so a version bump cannot mask a server change.
    const server = (files) =>
      Object.entries(files)
        .filter(([name]) => name.startsWith('dist/server/'))
        .sort();
    const original = server(await inventory(consumer));
    assert.ok(original.length);
    const historical = await rebuild(consumer.versions.browser);
    const unpack = ({ files }) =>
      Object.fromEntries(
        Object.entries(files).map(([name, hash]) => [name.slice('package/'.length), hash])
      );
    assert.deepEqual(server(unpack(historical)), original);
    const current =
      local.versions.browser === consumer.versions.browser
        ? historical
        : await rebuild(local.versions.browser);
    const shipped = server(await inventory(local));
    assert.deepEqual(shipped, server(unpack(current)));
  }
});

function changes(before, after) {
  const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...paths].filter((path) => before[path] !== after[path]).sort();
}

test('a cosmetic last change cannot hide a delivery change under the prior pin', async (t) => {
  const original = await baseline(t);
  const previous = await inventory(original);
  const cosmetic = { 'README.md': (text) => text + '\nOffline maintenance example.\n' };
  const delivery = await repack(t, original, {
    'dist/index.cjs': (text) => text.replace('/api/bugdrop-capability/v1/', '/fixture-only/v1/'),
  });
  const mixed = await repack(t, delivery.consumer, cosmetic);
  const maintenance = await repack(t, original, cosmetic);
  const candidate = await inventory(mixed.consumer);
  const allowed = ['README.md'];
  assert.deepEqual(changes(await inventory(delivery.consumer), candidate), allowed);
  assert.deepEqual(changes(previous, candidate), ['README.md', 'dist/index.cjs']);
  const checkMaintenance = async (archive, evidence) => {
    assert.deepEqual(
      evidence,
      {
        scope: 'sdk-package',
        change: 'integration',
        archiveDigest: archive.digest,
        widgetDigest: baselinePin,
        previousPin: baselinePin,
      },
      'Wrong package evidence'
    );
    const files = await inventory(archive.consumer);
    assert.deepEqual(changes(previous, files), allowed, 'Unexpected cumulative package changes');
  };
  // Only the archive binding fields are modeled. This is never a release receipt.
  const proof = {
    scope: 'sdk-package',
    change: 'integration',
    archiveDigest: maintenance.digest,
    widgetDigest: baselinePin,
    previousPin: baselinePin,
  };
  await assert.rejects(checkMaintenance(mixed, proof), /Wrong package evidence/);
  await assert.rejects(
    checkMaintenance(mixed, { ...proof, archiveDigest: mixed.digest }),
    /Unexpected cumulative/
  );
  for (const scope of ['classic-widget', 'sdk-adoption', 'managed-deployment']) {
    await assert.rejects(
      checkMaintenance(maintenance, { ...proof, scope }),
      /Wrong package evidence/
    );
  }
  await checkMaintenance(maintenance, proof);
  for (const { consumer } of [mixed, maintenance]) {
    for (const optIn of [false, true]) await probe(consumer, optIn, true);
  }
  assert.deepEqual(await inventory(original), previous);
});
