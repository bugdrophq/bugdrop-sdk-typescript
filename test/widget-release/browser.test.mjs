import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import {
  installConsumer,
  installPreviousBrowser,
} from '../../scripts/integration/packed-consumer.mjs';
import { readVerifiedScript, sha256 } from '../../scripts/integration/verified-script.mjs';
import {
  observeWidget,
  qualifyPackedBrowser,
  qualifyReleaseCandidate,
} from '../../scripts/widget-release/browser.mjs';
import { stableWidgetAlias } from '../../scripts/widget-release/receipt.mjs';

const api = `
  let open = false;
  globalThis.BugDrop = {
    open() { open = true; },
    close() { open = false; },
    hide() {}, show() {}, setTheme() {},
    isOpen() { return open; },
    isButtonVisible() { return true; },
  };
`;
const approved = Buffer.from(`(() => {
  globalThis.widgetExecutions = ['approved'];
  const script = document.currentScript;
  if (script.dispatchEvent(new CustomEvent('bugdrop:presentation-ready', {
    cancelable: true, detail: script.dataset.presentation,
  }))) throw new Error('Missing SDK presentation acknowledgment');
  ${api}
  window.dispatchEvent(new CustomEvent('bugdrop:ready'));
})();`);
const wrong = Buffer.from(approved.toString().replace("['approved']", "['incorrect']"));
const legacy = Buffer.from(`globalThis.widgetExecutions = ['stable-alias']; ${api}`);
const approvedDigest = '058d75eae61514573702ee967f65dd93a1829d70a6eea58034fa997e5c836dd5';
const pinPath = `/widget.managed.${approvedDigest}.js`;
const candidateUrl =
  'https://widget.bugdrop.dev/widget.managed.ade0221c97c51cc1b9cd28584a4b1b5577d9be1c02218b0739b5563f12fb7ab0.js';

function readFromFixture(expectedUrl, fixture) {
  return (route, asset) => {
    assert.equal(route.request().url(), expectedUrl);
    assert.deepEqual(asset, { url: expectedUrl, sha256: fixture.sha256 });
    return readVerifiedScript(
      {
        request: () => ({ method: () => route.request().method(), url: () => fixture.url }),
        fetch: (options) => route.fetch({ ...options, url: fixture.url }),
      },
      fixture
    );
  };
}

async function checkArchivedDefault(t, browser, origin, network) {
  const archive = process.env.BUGDROP_PREVIOUS_BROWSER_TARBALL;
  const digest = process.env.BUGDROP_PREVIOUS_BROWSER_SHA256;
  assert.equal(Boolean(archive), Boolean(digest), 'Provide both previous archive and digest');
  if (!archive) return;
  await assert.rejects(
    installPreviousBrowser(archive, '0'.repeat(64)),
    /Previous browser tarball SHA-256 mismatch/
  );
  const previous = await installPreviousBrowser(archive, digest);
  t.after(() => previous.close());
  t.diagnostic(`Archived browser package version: ${previous.versions.browser}`);

  const fixture = { url: `${origin}/widget.v1.js`, sha256: sha256(legacy) };
  network.length = 0;
  const results = await qualifyPackedBrowser(
    browser,
    previous,
    { url: stableWidgetAlias, sha256: fixture.sha256 },
    {
      useOverride: false,
      presentation: false,
      readScript: readFromFixture(stableWidgetAlias, fixture),
    }
  );
  assert.equal(results.length, 2);
  assert.deepEqual(network, [
    { method: 'GET', url: '/widget.v1.js' },
    { method: 'GET', url: '/widget.v1.js' },
  ]);
}

test('installed Chromium consumer qualifies pinned bytes and rejects substitutions', async (t) => {
  assert.equal(sha256(approved), approvedDigest);
  assert.notEqual(sha256(wrong), approvedDigest);
  const current = await installConsumer(resolve(import.meta.dirname, '../..'));
  t.after(() => current.close());
  let mode = 'approved';
  const network = [];
  const server = createServer((request, response) => {
    network.push({ method: request.method, url: request.url });
    if (request.url === pinPath && mode === 'redirect') {
      return response.writeHead(302, { Location: '/redirect-target.js' }).end();
    }
    if (request.url === pinPath && mode === 'approved') {
      return response
        .writeHead(200, { 'Content-Type': 'application/javascript', 'Content-Encoding': 'gzip' })
        .end(gzipSync(approved));
    }
    const body = request.url === '/widget.v1.js' ? legacy : mode === 'wrong' ? wrong : approved;
    return response.writeHead(200, { 'Content-Type': 'application/javascript' }).end(body);
  });
  await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));
  const origin = `http://widget-qualification.localhost:${server.address().port}`;
  const pin = { url: origin + pinPath, sha256: approvedDigest };
  const playwrightRoot = process.env.BUGDROP_WIDGET_RELEASE_PLAYWRIGHT_ROOT;
  const { chromium } = playwrightRoot
    ? createRequire(resolve(playwrightRoot, 'package.json'))('@playwright/test')
    : await import('@playwright/test');
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const preflight = await qualifyReleaseCandidate(browser, current, pin, {
    preflightOverride: true,
  });
  assert.equal(preflight.kind, 'widget-override-preflight');
  assert.equal(preflight.resolution, 'override');
  assert.equal(preflight.entries.length, 2);
  network.length = 0;
  await assert.rejects(
    qualifyReleaseCandidate(browser, current, pin),
    /classic script readback failed/
  );
  assert.deepEqual(network, []);

  const candidate = { url: candidateUrl, sha256: approvedDigest };
  const readScript = readFromFixture(candidateUrl, pin);
  const options = { useOverride: false, presentation: true, readScript };
  const candidateResults = await qualifyPackedBrowser(browser, current, candidate, options);
  assert.equal(candidateResults.length, 2);
  assert.deepEqual(network, [
    { method: 'GET', url: pinPath },
    { method: 'GET', url: pinPath },
  ]);

  for (const entry of ['classic', 'optIn']) {
    for (const [responseMode, failure] of [
      ['wrong', /SHA-256 mismatch/],
      ['redirect', /HTTP 200/],
      ['wrong-default', /Unexpected widget script/],
    ]) {
      mode = responseMode;
      network.length = 0;
      const wrongDefault = responseMode === 'wrong-default';
      const observed = await observeWidget(
        browser,
        current,
        entry,
        wrongDefault ? pin : candidate,
        options
      );
      assert.equal(observed.ready, false);
      assert.equal(observed.verified, 0);
      assert.equal(observed.providerCalls, 0);
      assert.equal(observed.providerPresent, false);
      assert.equal(observed.scriptPresent, false);
      assert.deepEqual(observed.fixtureExecutions, []);
      assert.equal(observed.failures.length, 1);
      assert.match(observed.failures[0], failure);
      assert.equal(observed.url, candidateUrl);
      assert.deepEqual(observed.requests, [{ method: 'GET', url: candidateUrl }]);
      assert.deepEqual(network, wrongDefault ? [] : [{ method: 'GET', url: pinPath }]);
    }
  }

  await checkArchivedDefault(t, browser, origin, network);
});
