import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { packSdk } from './pack-sdk.mjs';
import { sha256 } from './verified-script.mjs';

export async function installConsumer(repository, archive) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'bugdrop-consumer-')));
  const close = () => rm(directory, { recursive: true, force: true });
  try {
    archive ??= join(directory, packSdk(repository, directory).filename);
    const require = await installTarball(directory, archive);
    const browserPackage = '@bugdrophq/bugdrop';
    const installedRoot = join(directory, 'node_modules', browserPackage);
    const manifest = JSON.parse(await readFile(join(installedRoot, 'package.json')));
    assert.equal(manifest.name, browserPackage);
    const server = `${browserPackage}/server`;
    const installed = await realpath(require.resolve(server));
    assert.ok(installed.startsWith(join(installedRoot, 'dist/server') + '/'));

    const entry = join(directory, 'consumer.mjs');
    await writeFile(entry, `export { BugDrop } from '${server}';\n`);
    const { BugDrop } = await import(pathToFileURL(entry).href);
    return {
      directory,
      versions: { browser: manifest.version, server: manifest.version },
      browserPackage,
      browserArchive: archive,
      BugDrop,
      CommonJsBugDrop: require(server).BugDrop,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

async function installTarball(directory, archive) {
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({ private: true, type: 'module' })
  );
  execFileSync(
    'npm',
    [
      'install',
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--package-lock=false',
      archive,
    ],
    { cwd: directory, stdio: 'pipe' }
  );
  return createRequire(join(directory, 'package.json'));
}

export async function installBrowserArchive(
  archive,
  expectedSha256,
  browserPackage = '@bugdrop/browser'
) {
  const bytes = await readFile(archive);
  assert.equal(sha256(bytes), expectedSha256, 'Browser tarball SHA-256 mismatch');
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'bugdrop-packed-browser-')));
  const close = () => rm(directory, { recursive: true, force: true });
  try {
    const verifiedArchive = join(directory, 'browser.tgz');
    await writeFile(verifiedArchive, bytes);
    const require = await installTarball(directory, verifiedArchive);
    const installed = await realpath(require.resolve(browserPackage));
    const installedPackage = join(directory, 'node_modules', browserPackage);
    assert.ok(installed.startsWith(join(installedPackage, 'dist') + '/'));
    const { name, version } = JSON.parse(await readFile(join(installedPackage, 'package.json')));
    assert.equal(name, browserPackage);
    return { directory, browserPackage, versions: { browser: version }, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function loadBrowser(consumer, tokenProvider, binding, origin, widgetContract) {
  const bundled = await build({
    stdin: {
      contents: "import { BugDrop } from '@bugdrophq/bugdrop'; window.SDK = BugDrop;",
      resolveDir: consumer.directory,
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
  });
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: origin,
    runScripts: 'outside-only',
  });
  const { window } = dom;
  try {
    window.eval(bundled.outputFiles[0].text);
    for (const field of ['apiKey', 'userId', 'reporterId', 'subject', 'repo', 'labels', 'flow']) {
      assert.throws(
        () =>
          window.SDK.init({
            applicationId: 'app_fixture',
            tokenProvider,
            [field]: 'forbidden-canary',
          }),
        /unsupported/
      );
      assert.equal(window.document.querySelector('script'), null);
    }
    const controller = window.SDK.init({ applicationId: 'app_fixture', tokenProvider });
    const script = window.document.querySelector('script');
    assert.equal(script.dataset.sdkVersion, consumer.versions.browser);
    assert.equal(widgetContract.authentication.providerDatasetProperty, 'authTokenProvider');
    window.BugDrop = Object.fromEntries(
      widgetContract.methods.map((method) => [method, () => false])
    );
    script.dispatchEvent(new window.Event('load'));
    await controller.ready;
    const token = await window[script.dataset.authTokenProvider](binding);
    assert.equal(window.localStorage.length, 0);
    assert.equal(window.sessionStorage.length, 0);
    assert.ok(!window.document.documentElement.outerHTML.includes(token));
    return token;
  } finally {
    window.close();
  }
}

export async function readFixtures(repository) {
  return Object.fromEntries(
    await Promise.all(
      [
        'api-key-credential',
        'origin',
        'submission-binding',
        'capability-response',
        'capability-validation',
        'widget-public-api',
      ].map(async (name) => [
        name,
        JSON.parse(
          await readFile(resolve(repository, `packages/contracts/fixtures/${name}.v1.json`), 'utf8')
        ),
      ])
    )
  );
}
