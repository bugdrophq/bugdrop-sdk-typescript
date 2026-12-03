import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readVerifiedScript } from '../integration/verified-script.mjs';

const consumerUrl = 'http://sdk-qualification.localhost/';
const bundleUrl = `${consumerUrl}consumer.js`;
const entries = {
  classic: ['', 'BugDrop', 'tokenProvider'],
  optIn: ['/opt-in', 'BugDropOptIn', 'tokenProviderWithMetadata'],
};

async function bundleBrowser(consumer, entry) {
  const [subpath, exportName, provider] = entries[entry];
  const packageName = consumer.browserPackage + subpath;
  const bundle = await build({
    stdin: {
      contents: `
        import { ${exportName} } from '${packageName}';
        globalThis.loadWidget = async ({ widgetUrl, presentation }) => {
          const controller = ${exportName}.init({
            applicationId: 'app_sdk_release_qualification',
            ${provider}: () => {
              globalThis.providerCalls++;
              throw new Error('Qualification does not request capabilities');
            },
            ...(widgetUrl === undefined ? {} : { widgetUrl }),
            ...(presentation ? { presentation: { accentColor: '#a1236f' } } : {}),
            loadTimeoutMs: 15_000,
          });
          return { controller, script: document.querySelector('[data-auth-token-provider]') };
        };
        globalThis.providerCalls = 0;
      `,
      resolveDir: consumer.directory,
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
  });
  return bundle.outputFiles[0].text;
}

export async function observeWidget(
  browser,
  consumer,
  entry,
  asset,
  { useOverride, presentation, readScript = readVerifiedScript }
) {
  const bundle = await bundleBrowser(consumer, entry);
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const requests = [];
  const failures = [];
  let verified = 0;
  let contentType;
  let cacheControl;
  try {
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = request.url();
      if (request.method() === 'GET' && url === consumerUrl) {
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><title>SDK widget qualification</title><script src="/consumer.js"></script>',
        });
      }
      if (request.method() === 'GET' && url === bundleUrl) {
        return route.fulfill({ contentType: 'application/javascript', body: bundle });
      }
      requests.push({ method: request.method(), url });
      try {
        if (request.method() !== 'GET' || url !== asset.url || requests.length !== 1) {
          throw new Error('Unexpected widget script request');
        }
        const response = await readScript(route, asset);
        const headers = response.headers();
        contentType = headers['content-type'] ?? null;
        cacheControl = headers['cache-control'] ?? null;
        verified++;
        return await route.fulfill({ response });
      } catch (error) {
        failures.push(error.message);
        await route.abort().catch(() => {});
      }
    });
    const page = await context.newPage();
    await page.goto(consumerUrl);
    const observed = await page.evaluate(
      async (options) => {
        const { controller, script } = await globalThis.loadWidget(options);
        const { sdkVersion, authTokenProvider } = script.dataset;
        const url = script.src;
        let ready = false;
        try {
          await controller.ready;
          await controller.open();
          ready = await controller.isOpen();
        } catch {
          // Capture cleanup and requests when the controller rejects.
        }
        return {
          url,
          sdkVersion,
          ready,
          scriptPresent: script.isConnected,
          providerPresent: typeof globalThis[authTokenProvider] === 'function',
          providerCalls: globalThis.providerCalls,
          fixtureExecutions: globalThis.widgetExecutions ?? [],
        };
      },
      { widgetUrl: useOverride ? asset.url : undefined, presentation }
    );
    return { ...observed, requests, failures, verified, contentType, cacheControl };
  } finally {
    await context.close();
  }
}

export async function qualifyPackedBrowser(browser, consumer, asset, options) {
  const results = [];
  for (const entry of Object.keys(entries)) {
    const observed = await observeWidget(browser, consumer, entry, asset, options);
    assert.deepEqual(observed.failures, [], `${entry} script readback failed`);
    assert.deepEqual(observed.requests, [{ method: 'GET', url: asset.url }]);
    assert.equal(observed.verified, 1);
    assert.equal(observed.url, asset.url);
    assert.equal(observed.sdkVersion, consumer.versions.browser);
    assert.equal(observed.ready, true, `${entry} widget did not open`);
    assert.equal(observed.providerCalls, 0);
    results.push({ entry, contentType: observed.contentType, cacheControl: observed.cacheControl });
  }
  return results;
}

export async function qualifyReleaseCandidate(
  browser,
  consumer,
  asset,
  { preflightOverride = false } = {}
) {
  const entries = await qualifyPackedBrowser(browser, consumer, asset, {
    useOverride: preflightOverride,
    presentation: true,
  });
  return {
    kind: preflightOverride ? 'widget-override-preflight' : 'widget-release-qualification',
    resolution: preflightOverride ? 'override' : 'default',
    entries,
  };
}
