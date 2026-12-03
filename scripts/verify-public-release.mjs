import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkRuntimeExports } from './integration/runtime-exports.mjs';
import { provenanceType, verifyProvenance } from './widget-release/npm-provenance.mjs';

const [version, previousVersion, expectedSha] = process.argv.slice(2);
const { GITHUB_SHA, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
assert.match(version, /^\d+\.\d+\.\d+$/);
assert.match(previousVersion, /^\d+\.\d+\.\d+$/);
assert.match(expectedSha, /^[a-f0-9]{64}$/);
assert.match(GITHUB_SHA, /^[a-f0-9]{40}$/);
assert.equal(GITHUB_REPOSITORY, 'bugdrophq/bugdrop-sdk-typescript');
assert.match(GITHUB_RUN_ID, /^\d+$/);

const name = '@bugdrophq/bugdrop';
const registry = 'https://registry.npmjs.org';
const packageUrl = `${registry}/${encodeURIComponent(name)}`;
const archiveUrl = `${registry}/${name}/-/bugdrop-${version}.tgz`;
const attestationUrl = `${registry}/-/npm/v1/attestations/@bugdrophq%2fbugdrop@${version}`;
const remaining = (() => {
  const cutoff = Date.now() + 20 * 60_000;
  return () => cutoff - Date.now();
})();

async function readRegistry(url, decode) {
  const timeout = Math.min(20_000, remaining());
  if (timeout <= 0) return;
  try {
    const response = await fetch(url, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
    if (response.ok) return await response[decode]();
    if (![404, 429, 500, 502, 503, 504].includes(response.status)) {
      throw new Error(`npm registry returned HTTP ${response.status} for ${url}`);
    }
  } catch (error) {
    if (!(error instanceof TypeError) && error.name !== 'TimeoutError') throw error;
  }
}

async function waitForRegistry() {
  for (let delay = 5000; remaining() > 0; delay = Math.min(delay * 2, 30_000)) {
    const [packageInfo, metadata] = await Promise.all([
      readRegistry(packageUrl, 'json'),
      readRegistry(`${packageUrl}/${version}`, 'json'),
    ]);
    const latest = packageInfo?.['dist-tags']?.latest;
    if (latest !== undefined)
      assert.ok([previousVersion, version].includes(latest), 'Unexpected npm latest');
    if (metadata) {
      assert.equal(metadata.name, name);
      assert.equal(metadata.version, version);
      assert.equal(metadata.dist.tarball, archiveUrl);
      if (metadata.dist.attestations) {
        assert.equal(metadata.dist.attestations.url.toLowerCase(), attestationUrl.toLowerCase());
        assert.equal(metadata.dist.attestations.provenance?.predicateType, provenanceType);
      }
      const [archive, attestations] = await Promise.all([
        readRegistry(archiveUrl, 'arrayBuffer'),
        readRegistry(attestationUrl, 'json'),
      ]);
      if (archive) {
        const bytes = Buffer.from(archive);
        const digest = createHash('sha512').update(bytes);
        const base64 = digest.copy().digest('base64');
        assert.equal(
          createHash('sha256').update(bytes).digest('hex'),
          expectedSha,
          'Public archive bytes differ'
        );
        assert.equal(metadata.dist.integrity, `sha512-${base64}`);
        if (
          latest === version &&
          packageInfo.versions?.[version]?.dist.integrity === metadata.dist.integrity &&
          metadata.dist.attestations &&
          attestations?.attestations.some((a) => a.predicateType === provenanceType)
        ) {
          return { integrity: metadata.dist.integrity, digest: digest.digest('hex') };
        }
      }
    }
    const pause = Math.min(delay, remaining());
    if (pause > 0) await sleep(pause);
  }
  throw new Error(
    'Public npm metadata, archive or provenance did not converge within 20 minutes. Reconcile registry state before any retry.'
  );
}

const { integrity, digest } = await waitForRegistry();
const directory = await mkdtemp(join(tmpdir(), 'bugdrop-public-install-'));
const npm = (args) =>
  execFileSync('npx', ['--yes', 'npm@11.19.1', ...args, `--registry=${registry}`], {
    cwd: directory,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      npm_config_userconfig: '/dev/null',
      npm_config_globalconfig: '/dev/null',
    },
    encoding: 'utf8',
    timeout: 90_000,
  });

try {
  await writeFile(join(directory, 'package.json'), '{"private":true,"type":"module"}\n');
  npm([
    'install',
    '--save-exact',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    `${name}@${version}`,
  ]);
  const lock = JSON.parse(await readFile(join(directory, 'package-lock.json')));
  assert.deepEqual(Object.keys(lock.packages), ['', `node_modules/${name}`]);
  const installed = lock.packages[`node_modules/${name}`];
  assert.equal(installed.version, version);
  assert.equal(installed.integrity, integrity);
  assert.equal(installed.resolved, archiveUrl);
  const audit = JSON.parse(npm(['audit', 'signatures', '--json', '--include-attestations']));
  verifyProvenance(audit, {
    name,
    version,
    digest,
    repository: GITHUB_REPOSITORY,
    commit: GITHUB_SHA,
    runId: GITHUB_RUN_ID,
  });
  checkRuntimeExports(directory);
  console.log(
    JSON.stringify({
      name,
      version,
      sha256: expectedSha,
      integrity,
      sourceCommit: GITHUB_SHA,
      runId: GITHUB_RUN_ID,
    })
  );
} finally {
  await rm(directory, { recursive: true, force: true });
}
