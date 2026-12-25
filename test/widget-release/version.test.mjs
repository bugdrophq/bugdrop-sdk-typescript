import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { classify, inspectArchive } from '../../scripts/widget-release/classify.mjs';
import { installConsumer } from '../../scripts/integration/packed-consumer.mjs';
import { repository } from './offline-package.mjs';
import { rebuild } from '../../scripts/widget-release/version.mjs';

test('a README release can advance the SDK version with only the expected rebuilt bytes', async (t) => {
  const current = await installConsumer(repository);
  t.after(() => current.close());
  const previous = inspectArchive(current.browserArchive);
  const version = current.versions.browser;
  const next = version.replace(/\d+$/, (n) => String(Number(n) + 1));
  const manifest = 'packages/browser/package.json';
  const lock = 'package-lock.json';
  const paths = [manifest, lock, 'packages/browser/README.md'];
  const before = Object.fromEntries(
    await Promise.all(
      [manifest, lock].map(async (name) => [name, JSON.parse(await readFile(name))])
    )
  );
  const after = structuredClone(before);
  after[manifest].version = next;
  after[lock].packages['packages/browser'].version = next;
  const rebuilt = await rebuild(next);
  const candidate = structuredClone(rebuilt);
  candidate.files['package/README.md'] = 'a'.repeat(64);
  assert.notDeepEqual(previous.files, rebuilt.files);
  const proof = {
    before,
    after,
    version,
    next,
    previous: await rebuild(version),
    candidate: rebuilt,
  };
  assert.equal(classify(previous, candidate, paths, proof), 'integration');
  assert.equal(classify(previous, candidate, paths), 'delivery');
  for (const path of ['packages/browser/src/loader.ts', 'unknown'])
    assert.equal(classify(previous, candidate, [...paths, path], proof), 'delivery');
  for (const field of ['previous', 'candidate']) {
    const wrong = structuredClone(proof);
    wrong[field].files['package/dist/index.js'] = 'a'.repeat(64);
    assert.equal(classify(previous, candidate, paths, wrong), 'delivery');
  }
  for (const name of [manifest, lock]) {
    const wrong = structuredClone(proof);
    wrong.after[name].extra = true;
    assert.equal(classify(previous, candidate, paths, wrong), 'delivery');
  }
});
