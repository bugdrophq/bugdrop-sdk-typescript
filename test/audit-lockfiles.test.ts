import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const fixture = 'examples/hosted-fixture';
let root: string;

// Git hooks can export paths to the contributor's index and object store.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
);

function git(...args: string[]) {
  execFileSync('git', args, { cwd: root, env });
}

function write(file: string, contents: string) {
  writeFileSync(join(root, file), contents);
}

function run() {
  return spawnSync(process.execPath, ['scripts/audit-lockfiles.mjs'], {
    cwd: root,
    env: { ...env, npm_execpath: join(root, 'npm.cjs') },
    encoding: 'utf8',
  });
}

function report(dir: string, low = 0, moderate = 0, status = 0) {
  const vulnerabilities = { info: 0, low, moderate, high: 0, critical: 0, total: low + moderate };
  write(`${dir}/result.json`, JSON.stringify({ status, metadata: { vulnerabilities } }));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sdk-audit-'));
  git('init', '-q');
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, fixture), { recursive: true });
  copyFileSync('scripts/audit-lockfiles.mjs', join(root, 'scripts/audit-lockfiles.mjs'));
  write(
    'npm.cjs',
    `
    const args = process.argv.slice(2);
    for (const flag of ['audit', '--include=dev', '--json', '--package-lock-only', '--audit-level=moderate']) {
      if (!args.includes(flag)) throw Error(flag);
    }
    const result = JSON.parse(require('node:fs').readFileSync('result.json'));
    console.log(JSON.stringify(result));
    process.exitCode = result.status;
  `
  );
  for (const dir of ['.', fixture]) {
    write(`${dir}/package.json`, '{}');
    write(`${dir}/package-lock.json`, '{"lockfileVersion":3,"packages":{"":{}}}');
    report(dir);
  }
  git('add', '-f', 'package-lock.json', `${fixture}/package-lock.json`);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it('reports low findings without blocking', () => {
  report(fixture, 1);
  const result = run();
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(`${fixture}/package-lock.json: total=1 info=0 low=1`);
});

it.each(['.', fixture])('rejects moderate findings in %s and reports both trees', (dir) => {
  report(dir, 0, 1, 1);
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stdout).toMatch(/^package-lock.json: total=/);
  expect(result.stdout).toContain(`${fixture}/package-lock.json: total=`);
  expect(result.stdout).toContain('moderate=1');
});

it.each(['package-lock.json', 'npm-shrinkwrap.json'])('rejects unexpected tracked %s', (name) => {
  mkdirSync(join(root, 'new app'));
  const path = `new app/${name}`;
  write(path, '{}');
  git('add', '-f', path);
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(path);
});

it('rejects a missing tracked file', () => {
  rmSync(join(root, fixture, 'package-lock.json'));
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`${fixture}/package-lock.json`);
});

it('rejects untracked shrinkwrap shadowing the audited lockfile', () => {
  write(`${fixture}/npm-shrinkwrap.json`, '{}');
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Ambiguous lockfiles');
});

it('continues after a registry error and fails overall', () => {
  write('result.json', '{"error":{"code":"E503"},"status":1}');
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('package-lock.json: npm audit failed');
  expect(result.stdout).toContain(`${fixture}/package-lock.json: total=0`);
});

it('propagates a nonzero npm exit even with clean counts', () => {
  report('.', 0, 0, 2);
  expect(run().status).toBe(1);
});

it('fails on malformed fixture data before npm can report a clean tree', () => {
  write(`${fixture}/package-lock.json`, '{');
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`${fixture}/package-lock.json`);
});

it('rejects a stale fixture lockfile when the manifest has changed', () => {
  write(`${fixture}/package.json`, '{"devDependencies":{"tool":"1.0.0"}}');
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('devDependencies differ from package.json');
});

it('rejects a truncated tree even when the declared dependencies match', () => {
  const project = { devDependencies: { tool: '1.0.0' } };
  write(`${fixture}/package.json`, JSON.stringify(project));
  write(
    `${fixture}/package-lock.json`,
    JSON.stringify({ lockfileVersion: 3, packages: { '': project } })
  );
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Missing locked dependency tool');
});
