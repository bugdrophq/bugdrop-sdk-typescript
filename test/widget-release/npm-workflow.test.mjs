import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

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
