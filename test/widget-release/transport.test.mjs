import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { installConsumer, readFixtures } from '../../scripts/integration/packed-consumer.mjs';
import { launchChromium } from './chromium.mjs';

const capabilityPath = '/api/bugdrop-capability/v1/';
const submissionPath = '/v1/submissions';
const repository = resolve(import.meta.dirname, '../..');

async function bundleSdk(t) {
  const consumer = await installConsumer(repository);
  t.after(() => consumer.close());
  const bundle = await build({
    stdin: {
      contents: `export { BugDrop, createCustomerPolicyTokenProvider, createAnonymousTokenProvider }
        from '@bugdrophq/bugdrop';`,
      resolveDir: consumer.directory,
    },
    bundle: true,
    platform: 'browser',
    globalName: 'sdk',
    write: false,
  });
  return bundle.outputFiles[0].text;
}

// Runs inside Chromium. Only the final delivery is a stand-in for the hosted widget.
async function submit({ anonymous, gateway, binding, requestBody }) {
  const tokenProvider = anonymous
    ? globalThis.sdk.createAnonymousTokenProvider()
    : globalThis.sdk.createCustomerPolicyTokenProvider(() => 'fixture-csrf');
  const controller = globalThis.sdk.BugDrop.init({
    applicationId: 'app_transport_fixture',
    widgetUrl: globalThis.location.origin + '/widget.js',
    tokenProvider,
  });
  await controller.ready;
  const script = globalThis.document.querySelector('[data-auth-token-provider]');
  let token;
  try {
    token = await globalThis[script.dataset.authTokenProvider](binding);
  } catch (error) {
    return error.message;
  }

  try {
    const response = await fetch(gateway, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
        'X-BugDrop-Submission-Id': binding.submissionId,
      },
      body: requestBody,
      credentials: 'omit',
      redirect: 'error',
    });
    return response.status;
  } catch {
    return 'fixture delivery failed';
  }
}

async function startFixture(t, fixtures, mode) {
  const posts = [];
  const redirects = [];
  const methods = fixtures['widget-public-api'].methods;
  const server = createServer(async (request, response) => {
    const path = request.url;
    if (path === '/') {
      response.writeHead(200, {
        'Content-Type': 'text/html',
        'Set-Cookie': 'fixture=synthetic; HttpOnly; SameSite=Strict; Path=/',
      });
      return response.end('<!doctype html><title>Transport fixture</title>');
    }
    if (path === '/widget.js') {
      response.writeHead(200, { 'Content-Type': 'application/javascript' });
      return response.end(
        `window.BugDrop = Object.fromEntries(${JSON.stringify(methods)}.map(name => [name, () => false]));`
      );
    }
    if (path === '/redirect-target') {
      redirects.push(request.method);
      return response.writeHead(500).end();
    }
    const cors = {
      'Access-Control-Allow-Origin': reporter,
      'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-BugDrop-Submission-Id',
    };
    if (request.method === 'OPTIONS') return response.writeHead(204, cors).end();
    if (request.method !== 'POST') return response.writeHead(404).end();
    let body = '';
    for await (const chunk of request) body += chunk;
    const headers = request.headers;
    posts.push({
      url: 'http://' + headers.host + path,
      body,
      origin: headers.origin,
      site: headers['sec-fetch-site'],
      cookie: headers.cookie,
      csrf: headers['x-bugdrop-csrf-token'],
      authorization: headers.authorization,
      submissionId: headers['x-bugdrop-submission-id'],
    });
    if (
      (mode === 'capability-redirect' && path === capabilityPath) ||
      (mode === 'delivery-redirect' && path === submissionPath)
    ) {
      return response.writeHead(307, { ...cors, Location: '/redirect-target' }).end();
    }
    if (path === submissionPath) return response.writeHead(200, cors).end();
    if (path !== capabilityPath) return response.writeHead(404).end();
    const capability = {
      ...fixtures['capability-response'],
      expiresAt: new Date(Date.now() + 240_000).toISOString(),
    };
    if (mode === 'invalid') delete capability.token;
    response.writeHead(mode === 'denied' ? 403 : 200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    response.end(JSON.stringify(capability));
  });
  await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));
  const port = server.address().port;
  const reporter = 'http://sdk-reporter.localhost:' + port;
  const gateway = 'http://sdk-gateway.localhost:' + port + submissionPath;
  return { reporter, gateway, posts, redirects };
}

test('packed SDK authorizes through its browser hook before fixture delivery', async (t) => {
  const fixtures = await readFixtures(repository);
  const { bound: binding, requestBody } = fixtures['submission-binding'];
  const bundle = await bundleSdk(t);
  const browser = await launchChromium(t);
  const rejected = 'Unable to authorize BugDrop';
  for (const [name, mode, expected] of [
    ['customer policy sends the same-origin cookie and CSRF header', 'customer', 200],
    ['anonymous omits the existing cookie and CSRF header', 'anonymous', 200],
    ['capability redirect stops delivery', 'capability-redirect', rejected],
    ['invalid capability stops delivery', 'invalid', rejected],
    ['denied authorization stops delivery', 'denied', rejected],
    ['fixture submission rejects redirects', 'delivery-redirect', 'fixture delivery failed'],
  ]) {
    await t.test(name, async (t) => {
      const { reporter, gateway, posts, redirects } = await startFixture(t, fixtures, mode);
      const context = await browser.newContext({ serviceWorkers: 'block' });
      t.after(() => context.close());
      const blocked = [];
      await context.route('**/*', (route) => {
        const url = route.request().url();
        const origin = new URL(url).origin;
        if (origin === reporter || origin === new URL(gateway).origin) return route.continue();
        blocked.push(url);
        return route.abort();
      });
      const page = await context.newPage();
      await page.goto(reporter);
      await page.addScriptTag({ content: bundle });
      const anonymous = mode === 'anonymous';
      const result = await page.evaluate(submit, { anonymous, gateway, binding, requestBody });
      assert.deepEqual(blocked, []);
      assert.deepEqual(redirects, []);
      assert.equal(result, expected);
      const exchange = {
        url: reporter + capabilityPath,
        body: JSON.stringify(binding),
        origin: reporter,
        site: 'same-origin',
        cookie: anonymous ? undefined : 'fixture=synthetic',
        csrf: anonymous ? undefined : 'fixture-csrf',
        authorization: undefined,
        submissionId: undefined,
      };
      const delivery = {
        url: gateway,
        body: requestBody,
        origin: reporter,
        site: 'cross-site',
        cookie: undefined,
        csrf: undefined,
        authorization: 'Bearer ' + fixtures['capability-response'].token,
        submissionId: binding.submissionId,
      };
      assert.deepEqual(posts, expected === rejected ? [exchange] : [exchange, delivery]);
    });
  }
});
