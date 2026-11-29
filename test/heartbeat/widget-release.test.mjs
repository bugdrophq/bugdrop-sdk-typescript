import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readVerifiedScript, sha256 } from '../../scripts/integration/verified-script.mjs';
import { validateWidgetReleaseReceipt } from '../../scripts/widget-release/receipt.mjs';

const body = Buffer.from('synthetic widget artifact');
const digest = sha256(body);
const url = `https://widget.bugdrop.dev/widget.managed.${digest}.js`;
const release = {
  url,
  sha256: digest,
  deployment: 'fixture-deployment',
  version: 'fixture-version',
  verifiedAt: '2026-11-29T10:00:00.000Z',
};

test('only the separately approved digest and its exact production URL qualify the release receipt', () => {
  assert.deepEqual(validateWidgetReleaseReceipt({ ...release, unrelated: true }, digest), release);
  const other = 'a'.repeat(64);
  for (const invalid of [
    { ...release, url: 'https://widget.bugdrop.dev/widget.v1.js' },
    {
      ...release,
      url: release.url.replace('widget.bugdrop.dev', 'sdk-fixture-staging.bugdrop.dev'),
    },
    { ...release, url: `${release.url}?cache=1` },
    { ...release, url: release.url.replace('https:', 'http:') },
    { ...release, url: release.url.replace('https://', 'https://widget.bugdrop.dev@') },
    { ...release, url: release.url.replace(digest, other), sha256: other },
    { ...release, deployment: '' },
    { ...release, verifiedAt: 'yesterday' },
  ]) {
    assert.throws(() => validateWidgetReleaseReceipt(invalid, digest), /Widget release receipt/);
  }
  assert.throws(() => validateWidgetReleaseReceipt(release, digest.toUpperCase()), /SHA-256/);
  assert.throws(() => validateWidgetReleaseReceipt(release, digest.slice(0, 12)), /SHA-256/);
});

test('script readback rejects wrong bytes, redirects, alternate response URLs and non-GET requests', async () => {
  const scriptRoute = ({
    requestUrl = url,
    method = 'GET',
    responseUrl = url,
    status = 200,
    bytes = body,
  } = {}) => ({
    request: () => ({ method: () => method, url: () => requestUrl }),
    fetch: async (options) => {
      assert.deepEqual(options, { maxRedirects: 0 });
      return { url: () => responseUrl, status: () => status, body: async () => bytes };
    },
  });
  const asset = { url, sha256: digest };
  assert.equal((await readVerifiedScript(scriptRoute(), asset)).url(), url);
  for (const [input, reason] of [
    [{ requestUrl: 'https://widget.bugdrop.dev/widget.v1.js' }, /Unexpected widget script/],
    [{ method: 'POST' }, /Unexpected widget script/],
    [{ status: 302 }, /exact requested URL/],
    [{ responseUrl: `${url}?different` }, /exact requested URL/],
    [{ bytes: Buffer.from('wrong bytes') }, /SHA-256 mismatch/],
  ]) {
    await assert.rejects(readVerifiedScript(scriptRoute(input), asset), reason);
  }
});
