import { verifyHostHeaders } from './widget-release/selection.mjs';
import { rebuild } from './widget-release/version.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { installBrowserArchive } from './integration/packed-consumer.mjs';
import { sha256 } from './integration/verified-script.mjs';
import { qualifyReleaseCandidate } from './widget-release/browser.mjs';
import { requireSha256 } from './widget-release/receipt.mjs';

const sdkName = '@bugdrophq/bugdrop';
const registry = 'https://registry.npmjs.org';
const [command, version, previousVersion] = process.argv.slice(2);
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function compareVersions(left, right) {
  for (const [index, value] of left.split('.').entries()) {
    const delta = BigInt(value) - BigInt(right.split('.')[index]);
    if (delta !== 0n) return delta;
  }
  return 0n;
}

async function registryRead(url) {
  const response = await fetch(url, {
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, 200, `npm registry did not return HTTP 200 for ${url}`);
  return response;
}

function widgetPin(digest) {
  const sha256 = requireSha256(digest);
  return { sha256, url: `https://widget.bugdrop.dev/widget.managed.${sha256}.js` };
}

async function qualifyArchive(browser, archive, digest, packageVersion, widget) {
  const consumer = await installBrowserArchive(archive, digest, sdkName);
  try {
    assert.equal(consumer.versions.browser, packageVersion);
    const result = await qualifyReleaseCandidate(browser, consumer, widget);
    for (const entry of result.entries) {
      verifyHostHeaders(
        new Headers({
          'content-type': entry.contentType ?? '',
          'cache-control': entry.cacheControl ?? '',
        })
      );
    }
    return { version: packageVersion, digest, widget, ...result };
  } finally {
    await consumer.close();
  }
}

assert.ok(stable.test(version) && stable.test(previousVersion), 'Expected two stable SDK versions');

if (command === 'preflight') {
  const publish = process.argv[5];
  assert.ok(['true', 'false'].includes(publish), 'Expected a boolean publish request');
  assert.ok(
    publish === 'true'
      ? compareVersions(version, previousVersion) > 0n
      : compareVersions(version, previousVersion) >= 0n,
    'Publishing requires a newer SDK version than the previous public release'
  );
  const manifest = JSON.parse(await readFile('packages/browser/package.json', 'utf8'));
  assert.equal(manifest.name, sdkName);
  assert.equal(manifest.version, version);
  const packageInfo = await registryRead(`${registry}/${encodeURIComponent(sdkName)}`);
  const metadata = await packageInfo.json();
  assert.equal(metadata.versions?.[previousVersion]?.version, previousVersion);
  assert.equal(metadata['dist-tags']?.latest, previousVersion, 'npm latest changed');
  if (version !== previousVersion) {
    assert.ok(!metadata.versions?.[version], `${sdkName}@${version} already exists`);
  }
} else if (command === 'qualify') {
  const [bundle, widgetSha, previousWidgetSha] = process.argv.slice(5);
  const currentWidget = widgetPin(widgetSha);
  const previousWidget = widgetPin(previousWidgetSha || widgetSha);
  const filename = `bugdrophq-bugdrop-${version}.tgz`;
  const archive = join(bundle, 'vendor', filename);
  const provenance = JSON.parse(await readFile(join(bundle, 'provenance.json'), 'utf8'));
  assert.equal(provenance.sourceCommit, process.env.GITHUB_SHA);
  const digest = requireSha256(provenance.sha256[`vendor/${filename}`]);
  const previousMetadata = await registryRead(
    `${registry}/${encodeURIComponent(sdkName)}/${previousVersion}`
  );
  const previous = await previousMetadata.json();
  assert.equal(previous.name, sdkName);
  assert.equal(previous.version, previousVersion);
  const previousUrl = `${registry}/${sdkName}/-/bugdrop-${previousVersion}.tgz`;
  assert.equal(previous.dist.tarball, previousUrl);
  const previousResponse = await registryRead(previousUrl);
  const previousBytes = Buffer.from(await previousResponse.arrayBuffer());
  assert.equal(
    previous.dist.integrity,
    `sha512-${createHash('sha512').update(previousBytes).digest('base64')}`
  );
  const temporary = await mkdtemp(join(tmpdir(), 'bugdrop-npm-qualification-'));
  try {
    const previousArchive = join(temporary, 'previous.tgz');
    await writeFile(previousArchive, previousBytes);
    const browser = await chromium.launch();
    try {
      const candidate = await qualifyArchive(browser, archive, digest, version, currentWidget);
      const baseline = await qualifyArchive(
        browser,
        previousArchive,
        sha256(previousBytes),
        previousVersion,
        previousWidget
      );
      const rebuilt =
        currentWidget.sha256 === previousWidget.sha256 && version !== previousVersion
          ? { previous: await rebuild(previousVersion), candidate: await rebuild(version) }
          : undefined;
      console.log(JSON.stringify({ candidate, previous: baseline, rebuilt }, null, 2));
    } finally {
      await browser.close();
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
} else {
  throw new Error('Expected the release preflight or qualification command');
}
