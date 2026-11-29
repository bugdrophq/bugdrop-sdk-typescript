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

  let candidateDefault;
  for (const entry of ['classic', 'optIn']) {
    for (const [responseMode, failure] of [
      ['wrong', /SHA-256 mismatch/],
      ['redirect', /HTTP 200/],
      ['wrong-default', /Unexpected widget script/],
    ]) {
      mode = responseMode;
      network.length = 0;
      const observed = await observeWidget(browser, current, entry, pin, {
        presentation: true,
        useOverride: responseMode !== 'wrong-default',
      });
      assert.equal(observed.ready, false);
      assert.equal(observed.verified, 0);
      assert.equal(observed.providerCalls, 0);
      assert.equal(observed.providerPresent, false);
      assert.equal(observed.scriptPresent, false);
      assert.deepEqual(observed.fixtureExecutions, []);
      assert.equal(observed.failures.length, 1);
      assert.match(observed.failures[0], failure);
      if (responseMode === 'wrong-default') {
        assert.notEqual(observed.url, pin.url);
        candidateDefault ??= observed.url;
        assert.equal(observed.url, candidateDefault);
        assert.deepEqual(observed.requests, [{ method: 'GET', url: candidateDefault }]);
        assert.deepEqual(network, []);
      } else {
        assert.deepEqual(observed.requests, [{ method: 'GET', url: pin.url }]);
        assert.deepEqual(network, [{ method: 'GET', url: pinPath }]);
      }
    }
  }

  const previousArchive = process.env.BUGDROP_PREVIOUS_BROWSER_TARBALL;
  const previousDigest = process.env.BUGDROP_PREVIOUS_BROWSER_SHA256;
  assert.equal(
    Boolean(previousArchive),
    Boolean(previousDigest),
    'Provide both previous archive and digest'
  );
  t.diagnostic(`Rejected candidate default: ${candidateDefault}`);
  if (!previousArchive && candidateDefault !== stableWidgetAlias) return;
  let previous = current;
  if (previousArchive) {
    await assert.rejects(
      installPreviousBrowser(previousArchive, '0'.repeat(64)),
      /Previous browser tarball SHA-256 mismatch/
    );
    previous = await installPreviousBrowser(previousArchive, previousDigest);
    t.after(() => previous.close());
    t.diagnostic(`Archived browser package version: ${previous.versions.browser}`);
  }

  // Keep the browser's old URL selection, but serve fixture bytes on a named localhost host.
  const localAlias = { url: `${origin}/widget.v1.js`, sha256: sha256(legacy) };
  network.length = 0;
  const results = await qualifyPackedBrowser(
    browser,
    previous,
    { url: stableWidgetAlias, sha256: localAlias.sha256 },
    {
      useOverride: false,
      presentation: false,
      readScript: (route, asset) => {
        assert.equal(asset.url, stableWidgetAlias);
        return readVerifiedScript(
          {
            request: () => ({ method: () => route.request().method(), url: () => localAlias.url }),
            fetch: (options) => route.fetch({ ...options, url: localAlias.url }),
          },
          localAlias
        );
      },
    }
  );
  assert.equal(results.length, 2);
  assert.deepEqual(network, [
    { method: 'GET', url: '/widget.v1.js' },
    { method: 'GET', url: '/widget.v1.js' },
  ]);
});
