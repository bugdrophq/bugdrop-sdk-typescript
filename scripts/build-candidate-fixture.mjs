import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { installBrowserArchive } from './integration/packed-consumer.mjs';
import { sha256 } from './integration/verified-script.mjs';

const [archive, digest, directory, flag, widgetSha256, ...rest] = process.argv.slice(2);
const rich = flag === '--rich-preview-v1';
assert.ok(!rest.length && (flag === undefined || rich), 'Unsupported fixture profile');
if (rich)
  assert.equal(
    widgetSha256,
    '65a2537fea47382d7a5f5058e11547a7a0d9785fa67d7a8d188de63c8a92c1a2',
    'Unapproved Widget pin'
  );
const entryName = rich ? 'rich-preview' : 'candidate';
const sdk = '@bugdrophq/bugdrop';
const consumer = await installBrowserArchive(resolve(archive), digest, sdk);
try {
  await mkdir(directory);
  const root = join(consumer.directory, 'node_modules', sdk, 'dist');
  const hashes = {};
  for (const [entry, file, browser] of [
    [entryName + '-client', 'public/fixture.js', true],
    [entryName, 'worker.mjs', false],
  ]) {
    const outfile = join(directory, file);
    const alias = browser
      ? { [sdk]: join(root, 'index.js') }
      : { [sdk + '/server']: join(root, 'server/index.js') };
    const result = await build({
      entryPoints: ['examples/hosted-fixture/' + entry + '.ts'],
      bundle: true,
      // Drop source-path comments containing the random installation directory.
      minifyWhitespace: true,
      alias,
      outfile,
      define: {
        ARCHIVE_SHA256: JSON.stringify(digest),
        ...(rich ? { WIDGET_SHA256: JSON.stringify(widgetSha256) } : {}),
        ...(!browser ? { CLIENT_SHA256: JSON.stringify(hashes['public/fixture.js']) } : {}),
      },
      metafile: true,
      platform: browser ? 'browser' : 'node',
      format: browser ? 'iife' : 'esm',
      target: 'es2022',
    });
    const inputs = Object.keys(result.metafile.inputs).map((p) => resolve(p));
    assert.ok(inputs.includes(Object.values(alias)[0]));
    assert.ok(!inputs.some((p) => p.startsWith(resolve('packages') + '/')));
    hashes[file] = sha256(await readFile(outfile));
  }
  await writeFile(
    join(directory, 'identity.json'),
    JSON.stringify({
      version: 1,
      archiveDigest: digest,
      ...(rich ? { profile: 'rich-preview-v1', widgetSha256 } : {}),
      hashes,
      FIXTURE_ENABLED: 'false',
      CANDIDATE_ENABLED: 'false',
    }) + '\n'
  );
} finally {
  await consumer.close();
}
