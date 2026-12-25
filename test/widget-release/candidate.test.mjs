import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { installConsumer, readFixtures } from '../../scripts/integration/packed-consumer.mjs';
import { sha256 } from '../../scripts/integration/verified-script.mjs';
import { launchChromium } from './chromium.mjs';
import { repository } from './offline-package.mjs';

test('disabled packed candidate requires the exact, single-use native browser request', async (t) => {
  const consumer = await installConsumer(repository);
  t.after(() => consumer.close());
  const out = join(consumer.directory, 'bundle');
  const archive = consumer.browserArchive;
  const digest = sha256(await readFile(archive));
  const build = (hash, destination = out) =>
    execFileSync(
      process.execPath,
      ['scripts/build-candidate-fixture.mjs', archive, hash, destination],
      {
        stdio: 'pipe',
      }
    );
  assert.throws(() => build('0'.repeat(64)), /tarball SHA-256 mismatch/);
  build(digest);
  const { default: worker, FixtureState } = await import(join(out, 'worker.mjs'));
  const identity = JSON.parse(await readFile(join(out, 'identity.json')));
  const repeat = join(consumer.directory, 'repeat');
  build(digest, repeat);
  assert.deepEqual(JSON.parse(await readFile(join(repeat, 'identity.json'))), identity);
  for (const asset of ['public/fixture.js', 'worker.mjs']) {
    const bytes = await readFile(join(out, asset));
    assert.equal(sha256(bytes), identity.hashes[asset]);
    assert.deepEqual(await readFile(join(repeat, asset)), bytes);
  }
  assert.equal(identity.archiveDigest, digest);
  assert.equal(identity.CANDIDATE_ENABLED, 'false');
  const db = new Map();
  const storage = {
    get: (key) => db.get(key),
    put: (k, v) => db.set(k, v),
    transaction: (fn) => fn(storage),
  };
  const state = new FixtureState({ storage });
  const origin = 'https://candidate.localhost';
  const app = '40000000-0000-4000-8000-000000000001';
  const issuer = 'https://issuer.invalid/v1/submission-capabilities';
  const widgetUrl = 'https://widget.invalid/test.js';
  const { bound } = (await readFixtures(repository))['submission-binding'];
  const grant = {
    ...bound,
    applicationId: app,
    archiveDigest: digest,
    origin,
    issuer,
    widgetUrl,
    expires: Date.now() + 120000,
  };
  const attempts = [];
  let calls = 0,
    spent = false;
  const env = {
    ...identity,
    FIXTURE_ORIGIN: origin,
    APPLICATION_ID: app,
    WIDGET_URL: widgetUrl,
    OPERATOR_PASSWORD: 'synthetic-local-only-fixture-password',
    BUGDROP_API_KEY: `bd_api_v1.${Buffer.alloc(16, 1).toString('base64url')}.${Buffer.alloc(32, 2).toString('base64url')}`,
    BUGDROP_CAPABILITY_ENDPOINT: issuer,
    FIXTURE_STATE: { idFromName: (name) => name, get: () => state },
    ASSETS: { fetch: async () => new Response(await readFile(join(out, 'public/fixture.js'))) },
    CAPABILITY_SERVICE: {
      fetch: async () => {
        calls++;
        return Response.json({
          schemaVersion: 1,
          admission: 'managed-v1',
          token: 'synthetic',
          expiresAt: new Date(Date.now() + 240000).toISOString(),
        });
      },
    },
    CANDIDATE_AUTHORITY: {
      consume: async (value) => {
        attempts.push(structuredClone(value));
        if (spent) return false;
        spent = true;
        return true;
      },
    },
  };
  assert.equal((await worker.fetch(new Request(origin), env)).status, 503);
  env.FIXTURE_ENABLED = 'true';
  const { cookie, csrf, html, post } = await authenticate(worker, origin, env, digest, bound);
  const bundleRequest = () => new Request(origin + '/fixture.js', { headers: { cookie } });
  const script = await worker.fetch(bundleRequest(), env);
  assert.equal(script.status, 200);
  assert.equal(script.headers.get('x-bugdrop-candidate'), digest);
  assert.equal(
    sha256(Buffer.from(await script.arrayBuffer())),
    identity.hashes['public/fixture.js']
  );
  const stale = await worker.fetch(bundleRequest(), {
    ...env,
    ASSETS: { fetch: async () => new Response('different client') },
  });
  assert.equal(stale.status, 503);
  assert.equal(stale.headers.get('x-bugdrop-candidate'), null);
  assert.equal((await post()).status, 502);
  // Session authorization binds the submission ID on first use, even when
  // issuance is disabled. A second session needs its own valid binding.
  const alternate = { ...bound, submissionId: '018f1f2e-7b4a-7c3d-9e10-4f5a6b7c8d91' };
  const negative = await authenticate(worker, origin, env, digest, alternate);
  let authorized = 0;
  env.CANDIDATE_ENABLED = 'true';
  for (const change of [
    { archiveDigest: 'a'.repeat(64) },
    { submissionId: 'other' },
    { payloadDigest: 'x' },
    { expires: 0 },
    { applicationId: 'other' },
    { origin: issuer },
    { issuer: origin },
    { widgetUrl: issuer },
  ]) {
    env.CANDIDATE_APPROVAL = { ...grant, ...alternate, ...change };
    assert.equal((await negative.post()).status, 502);
    assert.equal(db.get('session:' + negative.cookie.split('=')[1]).requests, ++authorized);
  }
  assert.deepEqual(attempts, []);
  assert.equal(spent, false);
  assert.equal(calls, 0);
  env.CANDIDATE_APPROVAL = grant;
  assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 502);
  assert.deepEqual(attempts, [grant, grant]);
  assert.equal(calls, 1);
  await nativeClient(
    t,
    html,
    widgetUrl,
    bound,
    csrf,
    await readFile(join(out, 'public/fixture.js'))
  );
});

// Chromium attaches Sec-Fetch-Site after Playwright route interception.
// Observe the real unmodified POST on a separate loopback transport.
async function nativeClient(t, html, widgetUrl, bound, csrf, bundle) {
  const posts = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/') {
      res.setHeader('Set-Cookie', 'session=fixture; HttpOnly; SameSite=Strict; Path=/');
      res.setHeader('Content-Type', 'text/html');
      return res.end(html);
    }
    if (req.url === '/fixture.js') {
      res.setHeader('Content-Type', 'application/javascript');
      return res.end(bundle);
    }
    if (req.method !== 'POST') return res.writeHead(404).end();
    let body = '';
    for await (const part of req) body += part;
    posts.push([
      req.url,
      req.headers.origin,
      req.headers.cookie,
      req.headers['sec-fetch-site'],
      req.headers['x-bugdrop-csrf-token'],
      body,
    ]);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(
      JSON.stringify({
        schemaVersion: 1,
        token: 'synthetic',
        expiresAt: new Date(Date.now() + 240000).toISOString(),
      })
    );
  });
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve)
  );
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      })
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchChromium(t);
  const page = await browser.newPage({ serviceWorkers: 'block' });
  await page.route('**/*', async (route) => {
    const req = route.request();
    if (req.url() === widgetUrl)
      return route.fulfill({
        contentType: 'application/javascript',
        body: `
 const s=document.currentScript;
 s.dispatchEvent(new CustomEvent('bugdrop:rich-ready',{detail:'rich-v1',cancelable:true}));
 window.BugDrop=Object.fromEntries(['open','close','isOpen','isButtonVisible','setTheme','hide','show','registerVariant','registerFlow'].map(k=>[k,()=>{}]));
 window.BugDrop.open=()=>{window.result=window[s.dataset.authTokenProvider](${JSON.stringify(bound)}).catch(()=> 'denied')};
 `,
      });
    if (new URL(req.url()).origin !== origin) return route.abort();
    return route.continue();
  });
  await page.goto(origin);
  await page.locator('#open').click({ timeout: 5000 });
  assert.equal(await page.evaluate(() => globalThis.result), 'synthetic');
  await page.evaluate(() => {
    globalThis.dispatchEvent(new globalThis.PageTransitionEvent('pagehide', { persisted: true }));
    globalThis.dispatchEvent(new globalThis.PageTransitionEvent('pageshow', { persisted: true }));
  });
  assert.ok(await page.locator('#open').isDisabled());
  assert.match(await page.locator('#open').innerText(), /reload/i);
  assert.deepEqual(posts, [
    [
      '/api/bugdrop-capability/v1',
      origin,
      'session=fixture',
      'same-origin',
      csrf,
      JSON.stringify(bound),
    ],
  ]);
}

async function authenticate(worker, origin, env, digest, bound) {
  const login = await worker.fetch(
    new Request(origin + '/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'password=' + env.OPERATOR_PASSWORD,
    }),
    env
  );
  assert.equal(login.status, 303);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const session = await worker.fetch(new Request(origin, { headers: { cookie } }), env);
  assert.equal(session.headers.get('x-bugdrop-candidate'), digest);
  const html = await session.text();
  const csrf = html.match(/data-csrf="([^"]+)"/)[1];
  const post = () =>
    worker.fetch(
      new Request(origin + '/api/bugdrop-capability/v1', {
        method: 'POST',
        headers: {
          cookie,
          origin,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
          'x-bugdrop-csrf-token': csrf,
        },
        body: JSON.stringify(bound),
      }),
      env
    );
  return { cookie, csrf, html, post };
}
