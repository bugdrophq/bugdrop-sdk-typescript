import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { build as viteBuild } from 'vite';
import { installConsumer } from './integration/packed-consumer.mjs';
import { runtimeExports } from './integration/runtime-exports.mjs';

const repository = resolve(import.meta.dirname, '..');
const consumer = await installConsumer(repository, process.argv[2] && resolve(process.argv[2]));
const packageRoot = join(consumer.directory, 'node_modules/@bugdrophq/bugdrop');
const guardError = /cannot be imported into browser code/;
const forbidden =
  /@bugdrophq\/bugdrop-server|@bugdrop\/server|node:[\w/]+|BUGDROP_API_KEY|bd_api_v[12]|bd_auth_v[12]|Authorization|apiKey|data-repo|categoryLabels|installationId|reporterId|userId|pseudonym|GITHUB_TOKEN|SUPABASE_SERVICE_ROLE|browser-build-api-key-sentinel/;
const allowedBrowser =
  /^dist\/(?:index|opt-in|chunk-[\w-]+|loader-[\w-]+)\.(?:js|cjs|d\.ts|d\.cts)(?:\.map)?$/;
const allowedServer =
  /^dist\/server\/(?:index|opt-in|adapter|node|browser|chunk-[\w-]+|index-[\w-]+)\.(?:js|cjs|d\.ts|d\.cts)(?:\.map)?$/;
const production = {
  'process.env.NODE_ENV': '"production"',
  'process.env.NEXT_PUBLIC_BUGDROP_API_KEY': '"browser-build-api-key-sentinel"',
};

function checkOutput(text) {
  const match = text.match(forbidden);
  assert.ok(!match, `Browser output contains ${match?.[0]}`);
}

function checkInput(path, server, guard) {
  const distPath = relative(packageRoot, path);
  if (server) {
    assert.match(distPath, /^dist\/server\/browser\.(?:js|cjs)$/);
    guard.add(distPath);
  } else {
    assert.match(distPath, allowedBrowser);
  }
}

async function checkContents() {
  const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json')));
  for (const key of [
    'dependencies',
    'peerDependencies',
    'optionalDependencies',
    'bundledDependencies',
    'bundleDependencies',
  ]) {
    assert.equal(Object.keys(manifest[key] ?? {}).length, 0, key);
  }
  assert.deepEqual(Object.keys(manifest.exports), [
    '.',
    './opt-in',
    './server',
    './server/opt-in',
    './server/adapter',
    './server/node',
  ]);
  const files = (await readdir(packageRoot, { recursive: true, withFileTypes: true }))
    .filter((file) => file.isFile())
    .map((file) => relative(packageRoot, join(file.parentPath, file.name)));
  for (const file of files) {
    if (['package.json', 'README.md', 'LICENSE'].includes(file)) continue;
    assert.ok(
      allowedBrowser.test(file) || allowedServer.test(file),
      `Unexpected archive file: ${file}`
    );
    if (!allowedBrowser.test(file)) continue;
    const content = await readFile(join(packageRoot, file), 'utf8');
    if (!file.endsWith('.map')) checkOutput(content);
    else {
      const { sources, sourcesContent } = JSON.parse(content);
      for (const [index, source] of sources.entries()) {
        assert.match(
          source,
          /^\.\.\/(?:package\.json|src\/[^/]+\.ts|\.\.\/contracts\/src\/[^/]+\.ts)$/
        );
        // The sourced public manifest declares tooling commands and archive paths.
        if (source !== '../package.json') checkOutput(sourcesContent[index]);
      }
    }
  }
}

async function esbuildConsumer(source, server, dynamic) {
  const result = await build({
    absWorkingDir: consumer.directory,
    stdin: { contents: source, sourcefile: 'consumer.js', resolveDir: consumer.directory },
    bundle: true,
    minify: true,
    define: production,
    format: 'iife',
    platform: 'browser',
    write: false,
    metafile: true,
  });
  const guard = new Set();
  for (const input of Object.keys(result.metafile.inputs)) {
    if (input === 'consumer.js') continue;
    checkInput(resolve(consumer.directory, input), server, guard);
  }
  for (const output of Object.values(result.metafile.outputs)) assert.deepEqual(output.imports, []);
  const code = result.outputFiles[0].text;
  checkOutput(code);
  if (server) {
    assert.equal(guard.size, 1);
    await checkRejection(() => new Function(`${code}\nreturn globalThis.sdkProbe;`)(), dynamic);
  }
}

let viteProbe = 0;
async function viteConsumer(source, server, dynamic) {
  const entry = join(consumer.directory, 'vite-entry.mjs');
  await writeFile(entry, source);
  const outputs = await viteBuild({
    root: consumer.directory,
    mode: 'production',
    define: production,
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: 'esbuild',
      rollupOptions: {
        input: entry,
        output: { entryFileNames: '[name].mjs', chunkFileNames: '[name]-[hash].mjs' },
      },
    },
  });
  const guard = new Set();
  const chunks = [outputs].flat().flatMap((output) => output.output);
  const names = chunks.map((chunk) => chunk.fileName);
  for (const chunk of chunks) {
    assert.equal(chunk.type, 'chunk');
    for (const path of Object.keys(chunk.modules)) {
      if (path !== entry && path !== '\0vite/preload-helper.js') checkInput(path, server, guard);
    }
    for (const specifier of [...chunk.imports, ...chunk.dynamicImports])
      assert.ok(names.includes(specifier));
    checkOutput(chunk.code);
  }
  if (server) {
    assert.equal(guard.size, 1);
    const prefix = basename(entry, '.mjs');
    // Force a fresh entry module per probe while retaining relative chunk resolution.
    const runId = ++viteProbe;
    for (const chunk of chunks)
      await writeFile(join(consumer.directory, chunk.fileName), chunk.code);
    const url = pathToFileURL(join(consumer.directory, prefix + '.mjs'));
    url.searchParams.set('probe', runId);
    if (!dynamic) {
      await assert.rejects(import(url.href), guardError);
      return;
    }
    // Vite dispatches a preload error on window before rethrowing the chunk's error.
    globalThis.window = new EventTarget();
    try {
      await checkRejection(async () => {
        await import(url.href);
        return globalThis.sdkProbe;
      }, true);
    } finally {
      Reflect.deleteProperty(globalThis, 'window');
    }
  }
}

async function checkRejection(run, dynamic) {
  if (dynamic) {
    try {
      await assert.rejects(run, guardError);
    } finally {
      Reflect.deleteProperty(globalThis, 'sdkProbe');
    }
  } else {
    assert.throws(run, guardError);
  }
}

try {
  await checkContents();
  for (const [name] of Object.entries(runtimeExports).slice(0, 2)) {
    const source = `import * as SDK from '${name}'; globalThis.SDK = SDK;`;
    await esbuildConsumer(source, false, false);
    await viteConsumer(source, false, false);
  }
  for (const [name] of Object.entries(runtimeExports).slice(2)) {
    for (const [source, dynamic] of [
      [`import '${name}';`, false],
      [`globalThis.sdkProbe = import('${name}'); globalThis.sdkProbe.catch(() => {});`, true],
    ]) {
      await esbuildConsumer(source, true, dynamic);
      await viteConsumer(source, true, dynamic);
    }
  }
  console.log(
    'Packed browser boundary passed. Both browser entries and all four static and dynamic server imports checked with production esbuild and Vite.'
  );
} finally {
  await consumer.close();
}
