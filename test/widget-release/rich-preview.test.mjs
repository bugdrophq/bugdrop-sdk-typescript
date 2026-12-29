import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchChromium } from './chromium.mjs';
import { test } from 'node:test';
import { installConsumer } from '../../scripts/integration/packed-consumer.mjs';
import { sha256 } from '../../scripts/integration/verified-script.mjs';
import { repository } from './offline-package.mjs';
import { fixtureNamespace, signIn } from './rich-preview-session.mjs';

const origin = 'https://sdk-rich-fixture.bugdrop.dev';
const gateway = 'https://sdk-rich-preview.bugdrop.dev';
const pin = '0c16842ee3f3f6e3a32222e85ee56b02aad93deea8a43c07e68836bc972bc311';
const previous = '65a2537fea47382d7a5f5058e11547a7a0d9785fa67d7a8d188de63c8a92c1a2';
async function prepare(t) {
  const consumer = await installConsumer(repository);
  t.after(() => consumer.close());
  const out = join(consumer.directory, 'rich');
  const archive = consumer.browserArchive;
  const digest = sha256(await readFile(archive));
  function build(dir, widget) {
    execFileSync(
      process.execPath,
      ['scripts/build-candidate-fixture.mjs', archive, digest, dir, '--rich-preview-v1', widget],
      { stdio: 'pipe' }
    );
  }
  assert.throws(() => build(join(consumer.directory, 'stale'), previous), /Widget pin/);
  build(out, pin);
  const identity = JSON.parse(await readFile(join(out, 'identity.json')));
  assert.equal(identity.profile, 'rich-preview-v1');
  assert.equal(identity.widgetSha256, pin);
  assert.equal(identity.archiveDigest, digest);
  assert.equal(identity.FIXTURE_ENABLED, 'false');
  assert.equal(identity.CANDIDATE_ENABLED, 'false');
  assert.throws(() => build(join(consumer.directory, 'wrong'), 'f'.repeat(64)), /Widget pin/);
  const repeat = join(consumer.directory, 'again');
  build(repeat, pin);
  for (const file of ['public/fixture.js', 'worker.mjs', 'identity.json']) {
    assert.deepEqual(await readFile(join(out, file)), await readFile(join(repeat, file)));
  }
  const { default: worker, FixtureState } = await import(join(out, 'worker.mjs'));
  const client = await readFile(join(out, 'public/fixture.js'));
  assert.equal(sha256(client), identity.hashes['public/fixture.js']);
  assert.equal(sha256(await readFile(join(out, 'worker.mjs'))), identity.hashes['worker.mjs']);
  const bound = { submissionId: crypto.randomUUID(), payloadDigest: 'A'.repeat(43) };
  const calls = [],
    reads = [],
    attempts = [];
  let spent = false;
  const env = {
    ...identity,
    FIXTURE_ORIGIN: origin,
    APPLICATION_ID: crypto.randomUUID(),
    RUN_ID: crypto.randomUUID(),
    REPORTER_VERSION: { id: crypto.randomUUID() },
    START_MS: String(Date.now() - 5000),
    END_MS: String(Date.now() + 600000),
    WIDGET_URL: gateway + '/assets/bugdrop/' + pin + '/widget.js',
    OPERATOR_PASSWORD: 'synthetic-only-preview-password-for-tests',
    BUGDROP_API_KEY:
      'bd_api_v1.' +
      Buffer.alloc(16, 1).toString('base64url') +
      '.' +
      Buffer.alloc(32, 2).toString('base64url'),
    BUGDROP_CAPABILITY_ENDPOINT: gateway + '/v1/submission-capabilities',
    FIXTURE_STATE: fixtureNamespace(FixtureState),
    ASSETS: { fetch: async () => new Response(client) },
    CAPABILITY_SERVICE: {
      async fetch(r) {
        calls.push([r.url, await r.json()]);
        return Response.json({
          schemaVersion: 1,
          admission: 'managed-v1',
          token: 'synthetic',
          expiresAt: new Date(Date.now() + 240000).toISOString(),
        });
      },
    },
    RICH_AUTHORITY: {
      async readRichV1(scope) {
        reads.push(scope);
        return { ...scope, ...bound };
      },
      async consumeRichV1(grant) {
        attempts.push(grant);
        if (spent) return false;
        spent = true;
        return true;
      },
    },
  };
  const run = async (path, options = {}, changes = {}) => {
    const pending = [];
    const res = await worker.fetch(
      new Request(origin + path, options),
      { ...env, ...changes },
      { waitUntil: (p) => pending.push(p) }
    );
    await Promise.all(pending);
    return res;
  };
  for (const path of ['/', '/login', '/fixture.js', '/api/bugdrop-capability/v1']) {
    assert.equal((await run(path)).status, 503);
  }
  env.FIXTURE_ENABLED = 'true';
  assert.equal((await run('/')).status, 503);
  env.CANDIDATE_ENABLED = 'true';
  for (const bad of [
    { RUN_ID: 'bad' },
    { REPORTER_VERSION: {} },
    { START_MS: '0' },
    { END_MS: String(Date.now() + 1200001) },
    { CAPABILITY_SERVICE: null },
    { HEARTBEAT_BUILD: '0'.repeat(40) },
    { SELF_SERVICE_BINDING: '1' },
    { WIDGET_URL: env.WIDGET_URL.replace(pin, previous) },
    { WIDGET_URL: env.WIDGET_URL + '?next' },
    { BUGDROP_CAPABILITY_ENDPOINT: origin },
    { CANDIDATE_APPROVAL: {} },
    { RICH_AUTHORITY: null },
  ])
    assert.equal((await run('/', {}, bad)).status, 503);
  assert.equal((await run('/fixture.js')).status, 502);
  const login = (changes) => signIn(run, env, client, changes);
  const { text, headers, csrf } = await login();
  const post = (changes = {}, opts = {}) =>
    run(
      '/api/bugdrop-capability/v1',
      { method: 'POST', headers, body: JSON.stringify(bound), ...opts },
      changes
    );
  return { text, client, env, bound, post, headers, reads, calls, attempts, csrf, run, login };
}

test('a rich login stays within one run, application and deployment', async (t) => {
  const { run, headers, post, reads, attempts, calls, env } = await prepare(t);
  const previous = { headers: { cookie: headers.cookie } };
  const assets = t.mock.method(env.ASSETS, 'fetch');
  for (const change of [
    { RUN_ID: crypto.randomUUID() },
    { APPLICATION_ID: crypto.randomUUID() },
    { REPORTER_VERSION: { id: crypto.randomUUID() } },
  ]) {
    const page = await run('/', previous, change);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes('Operator sign in'), 'Previous login survived a scope change');
    assert.doesNotMatch(html, /data-csrf|id="open"|fixture\.js/);
    assert.equal((await run('/fixture.js', previous, change)).status, 502);
    assert.equal((await post(change)).status, 502);
  }
  assert.equal(assets.mock.callCount(), 0);
  assert.deepEqual([reads, attempts, calls], [[], [], []]);
});

test('a pending authorization cannot reserve a submission in the next run', async (t) => {
  const { login, env, run, post, csrf, reads, attempts, calls } = await prepare(t);
  const next = { RUN_ID: crypto.randomUUID() };
  const fresh = await login(next);
  assert.notEqual(fresh.csrf, csrf);
  const { headers } = fresh;
  assert.equal(await (await run('/', { headers }, next)).text(), fresh.text);
  const stale = { ...headers, 'x-bugdrop-csrf-token': csrf };
  assert.equal((await post(next, { headers: stale })).status, 502);
  assert.deepEqual([reads, attempts, calls], [[], [], []]);

  // Run A holds its lease while run B authorizes the same submission ID.
  let second;
  const first = await post({
    RICH_AUTHORITY: {
      ...env.RICH_AUTHORITY,
      async readRichV1() {
        second = await post(next, { headers });
        return null;
      },
    },
  });
  assert.equal(first.status, 502);
  assert.equal(second?.status, 200);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].runId, next.RUN_ID);
  assert.equal(reads[0].sessionDigest, sha256(fresh.csrf));
  assert.equal(attempts.length, 1);
  assert.equal(calls.length, 1);
});

test('rich fixture selects a closed packed profile and binds the approved staging exchange', async (t) => {
  const { env, bound, post, headers, reads, calls, attempts, csrf } = await prepare(t);
  for (const change of [
    { cookie: '' },
    { origin: gateway },
    { 'x-bugdrop-csrf-token': 'invalid' },
  ]) {
    assert.equal((await post({}, { headers: { ...headers, ...change } })).status, 502);
  }
  assert.deepEqual(reads, []);
  const changed = (props) => ({
    RICH_AUTHORITY: {
      ...env.RICH_AUTHORITY,
      readRichV1: async (scope) => ({ ...scope, ...bound, ...props }),
    },
  });
  for (const props of [
    { sessionDigest: 'wrong' },
    { clientDigest: 'wrong' },
    { deploymentId: crypto.randomUUID() },
    { environment: 'production' },
    { submissionId: crypto.randomUUID() },
  ]) {
    assert.equal((await post(changed(props))).status, 502);
  }
  assert.deepEqual(attempts, []);
  assert.deepEqual(calls, []);
  assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 502);
  assert.equal(calls.length, 1);
  assert.equal(attempts.length, 2);
  assert.equal(reads[0].sessionDigest, sha256(csrf));
  assert.deepEqual(attempts[0], { ...reads[0], ...bound });
  assert.equal(calls[0][0], env.BUGDROP_CAPABILITY_ENDPOINT);
  assert.equal(calls[0][1].environment, 'staging');
  assert.equal(calls[0][1].admission, 'managed-v1');
  assert.equal(calls[0][1].submissionId, bound.submissionId);
  assert.equal(calls[0][1].payloadDigest, bound.payloadDigest);
  assert.equal(calls[0][1].origin, origin);
});

test('the packed root interlock holds locally, spends before awaiting and cannot survive navigation', async (t) => {
  const { text, client, bound, env } = await prepare(t);
  const browser = await launchChromium(t);
  for (const mode of ['once', 'changed', 'navigate', 'expire']) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      serviceWorkers: 'block',
    });
    const posts = [],
      unexpected = [];
    await page.clock.install();
    await page.route('**/*', async (route) => {
      const r = route.request();
      if (r.url() === origin + '/') return route.fulfill({ contentType: 'text/html', body: text });
      if (r.url() === origin + '/fixture.js')
        return route.fulfill({ contentType: 'application/javascript', body: client });
      if (r.url() === env.WIDGET_URL)
        return route.fulfill({
          contentType: 'application/javascript',
          body: `
     const s=document.currentScript;
     s.dispatchEvent(new CustomEvent('bugdrop:rich-ready',{detail:'rich-v1',cancelable:true}));
     window.BugDrop=Object.fromEntries(['open','close','isOpen','isButtonVisible','setTheme','hide','show','registerVariant','registerFlow'].map(k=>[k,()=>{}]));
     window.call=arg=>window[s.dataset.authTokenProvider](arg).catch(()=> 'denied');
     window.marker=()=>window[s.dataset.sessionProvider]()?.rootAuthorization;
    `,
        });
      if (r.url() === origin + '/api/bugdrop-capability/v1') {
        posts.push(r.postDataJSON());
        return route.fulfill({ status: 502, body: '{}' });
      }
      unexpected.push(r.url());
      return route.abort();
    });
    await page.goto(origin);
    await page.locator('#open').click();
    const invoke = (value) => page.evaluate((arg) => globalThis.call(arg), value);
    assert.equal(await invoke(bound), 'denied');
    assert.deepEqual(await page.evaluate(() => globalThis.marker()), { phase: 'held', ...bound });
    assert.deepEqual(JSON.parse(await page.locator('output').textContent()), bound);
    assert.deepEqual(posts, []);
    await page.getByRole('button', { name: 'Allow one authorization attempt' }).click();
    assert.deepEqual(await page.evaluate(() => globalThis.marker()), { phase: 'armed', ...bound });
    if (mode === 'expire') await page.clock.fastForward(10001);
    if (mode === 'navigate')
      await page.evaluate(() =>
        globalThis.dispatchEvent(
          new globalThis.PageTransitionEvent('pagehide', { persisted: true })
        )
      );
    if (mode === 'changed')
      assert.equal(await invoke({ ...bound, payloadDigest: 'B' + 'A'.repeat(42) }), 'denied');
    assert.deepEqual(await Promise.all([invoke(bound), invoke(bound)]), ['denied', 'denied']);
    assert.equal(await invoke(bound), 'denied');
    assert.deepEqual(posts, mode === 'once' ? [bound] : []);
    assert.deepEqual(unexpected, []);
    await page.close();
  }
});

test('cancellation during one-shot consumption cannot start issuance', async (t) => {
  const { post, env, calls } = await prepare(t);
  const controller = new AbortController();
  let consumes = 0;
  const authority = {
    ...env.RICH_AUTHORITY,
    async consumeRichV1() {
      consumes++;
      controller.abort();
      return true;
    },
  };
  const response = await post({ RICH_AUTHORITY: authority }, { signal: controller.signal });
  assert.equal(response.status, 503);
  assert.equal(consumes, 1);
  assert.deepEqual(calls, []);
});
