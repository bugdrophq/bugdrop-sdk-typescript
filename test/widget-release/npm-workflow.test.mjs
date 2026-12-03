import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { createAnonymousNpm } from '../../scripts/widget-release/anonymous-npm.mjs';
import { provenanceType, verifyProvenance } from '../../scripts/widget-release/npm-provenance.mjs';

const root = new URL('../../', import.meta.url);
const workflow = parse(await readFile(new URL('.github/workflows/npm-release.yml', root), 'utf8'));
const ci = parse(await readFile(new URL('.github/workflows/ci.yml', root), 'utf8'));

test('only the protected main-branch publish job can get an npm identity', () => {
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.equal(workflow.on.workflow_dispatch.inputs.publish.default, false);
  assert.deepEqual(workflow.permissions, {});
  assert.ok(Object.hasOwn(ci.on, 'workflow_call'));
  assert.match(ci.concurrency.group, /github\.event_name == 'workflow_dispatch' && github\.run_id/);
  assert.equal(workflow.jobs.ci.uses, './.github/workflows/ci.yml');
  assert.equal(workflow.jobs.prepare.needs, 'ci');
  assert.equal(workflow.jobs.publish.needs, 'prepare');
  assert.equal(workflow.jobs.publish.environment, 'npm-release');
  assert.match(workflow.jobs.publish.if, /^inputs\.publish && /);
  assert.match(workflow.jobs.publish.if, /github\.ref == 'refs\/heads\/main'/);
  assert.match(
    workflow.jobs.publish.if,
    /github\.repository == 'bugdrophq\/bugdrop-sdk-typescript'/
  );
  assert.deepEqual(
    Object.keys(workflow.jobs).filter((job) => workflow.jobs[job].permissions?.['id-token']),
    ['publish']
  );
  assert.deepEqual(workflow.jobs.publish.permissions, { 'id-token': 'write' });
  assert.deepEqual(workflow.jobs['verify-public'].needs, ['prepare', 'publish']);
  assert.deepEqual(workflow.jobs['github-release'].needs, ['prepare', 'verify-public']);
  assert.deepEqual(Object.keys(workflow.jobs.prepare.outputs), ['artifact_id', 'sdk_sha']);
  assert.equal(workflow.jobs['verify-public']['timeout-minutes'], 25);
  assert.equal(workflow.jobs['verify-public'].permissions, undefined);
  assert.equal((JSON.stringify(workflow).match(/npm@11\.19\.1 publish/g) ?? []).length, 1);
  assert.doesNotMatch(JSON.stringify(workflow), /bugdrophq-bugdrop-server/);
});

test('public workflow rejects duplicate and invalid versions before reading npm', () => {
  for (const [version, previous, reason] of [
    ['0.2.1', '0.2.1', /requires a newer SDK version/],
    ['0.2.2-rc.0', '0.2.1', /Expected two stable SDK versions/],
  ]) {
    const run = spawnSync(
      process.execPath,
      ['scripts/npm-release.mjs', 'preflight', version, previous, 'true'],
      { cwd: fileURLToPath(root), encoding: 'utf8' }
    );
    assert.equal(run.status, 1);
    assert.match(run.stderr, reason);
  }
});

test('the anonymous release launcher starts the pinned npm with distinct empty configs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bugdrop-npm-launcher-'));
  try {
    const registry = 'https://registry.npmjs.org';
    await writeFile(join(directory, 'package.json'), '{"private":true}\n');
    const npm = await createAnonymousNpm(directory, registry);
    assert.equal(npm(['--version']).trim(), '11.19.1');
    const config = JSON.parse(npm(['config', 'list', '--json']));
    assert.equal(config.registry, new URL(registry).href);
    assert.deepEqual(config.omit, ['dev']);
    assert.notEqual(config.userconfig, config.globalconfig);
    assert.equal(config.userconfig, join(directory, 'user.npmrc'));
    assert.equal(config.globalconfig, join(directory, 'global.npmrc'));
    assert.equal(await readFile(config.userconfig, 'utf8'), '');
    assert.equal(await readFile(config.globalconfig, 'utf8'), '');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('prepare rejects a known conflicting tag before the publish job can run', () => {
  const tagCheck = workflow.jobs.prepare.steps.find((step) => step.id === 'tag-preflight');
  assert.equal(tagCheck.if, 'inputs.publish');
  for (const [ref, sha, expected] of [
    ['refs/tags/v0.2.2', 'other', 1],
    ['refs/tags/v0.2.2', 'candidate', 0],
    ['refs/tags/v0.2.2-rc.0', 'other', 0],
  ]) {
    const feed = JSON.stringify([{ ref, object: { type: 'commit', sha } }]);
    const run = spawnSync(
      'bash',
      ['-eo', 'pipefail', '-c', `gh() { printf '%s' "$REF_FEED"; }\n${tagCheck.run}`],
      {
        cwd: fileURLToPath(root),
        encoding: 'utf8',
        env: { ...process.env, REF_FEED: feed, VERSION: '0.2.2', GITHUB_SHA: 'candidate' },
      }
    );
    assert.equal(run.status, expected, run.stderr);
  }
});

test('release provenance must bind the verified archive to the expected workflow, run and source', () => {
  const expected = {
    name: '@bugdrophq/bugdrop',
    version: '0.3.0',
    digest: 'ab'.repeat(64),
    repository: 'bugdrophq/bugdrop-sdk-typescript',
    commit: 'cd'.repeat(20),
    runId: '123',
  };
  const source = `https://github.com/${expected.repository}`;
  const statement = {
    predicateType: provenanceType,
    subject: [{ name: 'pkg:npm/%40bugdrophq/bugdrop@0.3.0', digest: { sha512: expected.digest } }],
    predicate: {
      buildDefinition: {
        buildType: 'https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1',
        externalParameters: {
          workflow: {
            repository: source,
            path: '.github/workflows/npm-release.yml',
            ref: 'refs/heads/main',
          },
        },
        internalParameters: { github: { event_name: 'workflow_dispatch' } },
        resolvedDependencies: [
          {
            uri: `git+${source}@refs/heads/main`,
            digest: { gitCommit: expected.commit },
          },
        ],
      },
      runDetails: { metadata: { invocationId: `${source}/actions/runs/123/attempts/1` } },
    },
  };
  const audit = (value) => ({
    invalid: [],
    missing: [],
    verified: [
      {
        name: expected.name,
        version: expected.version,
        attestationBundles: [
          {
            predicateType: provenanceType,
            bundle: {
              dsseEnvelope: { payload: Buffer.from(JSON.stringify(value)).toString('base64') },
            },
          },
        ],
      },
    ],
  });
  verifyProvenance(audit(statement), expected);
  assert.throws(() => verifyProvenance(audit(statement), { ...expected, digest: '00'.repeat(64) }));
  assert.throws(() => verifyProvenance(audit(statement), { ...expected, commit: '00'.repeat(20) }));
  assert.throws(() => verifyProvenance(audit(statement), { ...expected, runId: '124' }));
  statement.predicate.buildDefinition.externalParameters.workflow.path = '.github/workflows/ci.yml';
  assert.throws(() => verifyProvenance(audit(statement), expected));
});
