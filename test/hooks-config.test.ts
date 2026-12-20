import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createRepo } from './hook-worktrees';

const script = 'scripts/hooks-config.mjs';
let repo: ReturnType<typeof createRepo>;

beforeEach(() => {
  repo = createRepo();
});
afterEach(() => repo?.cleanup());

function hooks(cwd: string) {
  return repo.run(cwd, 'scripts/hooks-status.mjs').stdout;
}

it('isolates repeated enable and disable from existing and future worktrees', () => {
  const { root, link, run, snapshot, git } = repo;
  const target = link('selected checkout');
  const existing = link('existing');
  const before = [root, existing, target].map(snapshot);
  expect(run(target, script, 'enable', '--dry-run').status).toBe(0);
  expect([root, existing, target].map(snapshot)).toEqual(before);
  const enabled = run(target, script, 'enable');
  expect(enabled.stderr).toBe('');
  expect(enabled.status).toBe(0);
  expect(run(target, script, 'enable').status).toBe(0);
  expect(hooks(target)).toContain('worktree ".githooks"');
  expect(hooks(existing)).toContain('ready  existing');
  expect(hooks(root)).toContain('ready  primary');
  expect([root, existing].map(snapshot)).toEqual(before.slice(0, 2));
  const future = join(root, '../future');
  git(target, 'worktree', 'add', '-q', '-b', 'future', future, 'HEAD');
  expect(hooks(future)).toContain('default ');
  expect(run(target, script, 'disable').status).toBe(0);
  expect(run(target, script, 'disable').status).toBe(0);
  expect(hooks(target)).toContain('ready  selected-checkout');
  expect(hooks(future)).toContain('default ');
});

it('preserves custom, inherited, deliberately empty and default hook settings', () => {
  const { root, git, run, snapshot } = repo;
  for (const path of ['custom hooks', '', '.githooks']) {
    git(root, 'config', '--global', 'core.hooksPath', path);
    const before = snapshot(root);
    expect(run(root, script, 'enable').status).toBe(1);
    expect(run(root, script, 'disable').status).toBe(0);
    expect(snapshot(root)).toEqual(before);
    expect(git(root, 'config', '--get', 'core.hooksPath')).toBe(path);
  }
  git(root, 'config', '--global', '--unset', 'core.hooksPath');
  writeFileSync(join(root, '.git/hooks/pre-commit'), 'custom');
  expect(run(root, script, 'enable').status).toBe(1);
  expect(hooks(root)).toContain('existing default hooks');
});

it('leaves disabled extensions, detached, locked and mismatched targets alone', () => {
  const { root, git, link, run, snapshot } = repo;
  const locked = link('reserved');
  git(root, 'worktree', 'lock', locked);
  expect(run(locked, script, 'enable').status).toBe(1);
  expect(run(link('detached', true), script, 'enable').status).toBe(1);
  expect(run(root, join(locked, script), 'enable').status).toBe(1);
  git(root, 'config', 'extensions.worktreeConfig', 'false');
  const before = snapshot(root);
  expect(run(root, script, 'enable').status).toBe(1);
  expect(snapshot(root)).toEqual(before);
});

it('rolls back the new include file if Git cannot update config', () => {
  const { root, run, snapshot } = repo;
  const lock = join(root, '.git/config.worktree.lock');
  writeFileSync(lock, 'busy');
  const before = snapshot(root);
  const result = run(root, script, 'enable');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('config.worktree');
  expect(snapshot(root)).toEqual(before);
  expect(existsSync(join(root, '.git/bugdrop-hooks.config'))).toBe(false);
  expect(readFileSync(lock, 'utf8')).toBe('busy');
});

it('preserves a preexisting config file and later edits', () => {
  const { root, run, link, git, snapshot } = repo;
  const file = join(root, '.git/bugdrop-hooks.config');
  writeFileSync(file, 'custom');
  expect(run(root, script, 'enable').status).toBe(1);
  expect(readFileSync(file, 'utf8')).toBe('custom');
  const other = link('edited');
  expect(run(other, script, 'enable').status).toBe(0);
  git(other, 'config', '--worktree', 'core.hooksPath', 'custom');
  const before = snapshot(other);
  expect(run(other, script, 'disable').status).toBe(1);
  expect(snapshot(other)).toEqual(before);
  expect(git(other, 'config', '--get', 'core.hooksPath')).toBe('custom');
});

it('preserves the original automatic install for single clones and skips multi-worktree setup', () => {
  const { root, link, git, run } = repo;
  const install = 'scripts/install-git-hooks.mjs';
  const other = link('second');
  expect(run(other, install).status).toBe(0);
  expect(hooks(root)).toContain('ready  primary');
  git(root, 'worktree', 'remove', '--force', other);
  expect(run(root, install).status).toBe(0);
  expect(git(root, 'config', '--local', 'core.hooksPath')).toBe('.githooks');
  expect(run(root, script, 'disable').status).toBe(0);
  expect(git(root, 'config', '--local', 'core.hooksPath')).toBe('.githooks');
});

it('refuses an ambiguous Git directory and a modified managed file', () => {
  const { root, link, run, git, snapshot } = repo;
  const pattern = link('pattern[1]', true);
  const attempt = run(pattern, script, 'enable');
  expect(attempt.status).toBe(1);
  expect(attempt.stderr).toContain('Cannot match');
  expect(run(root, script, 'enable').status).toBe(0);
  const file = join(git(root, 'rev-parse', '--absolute-git-dir'), 'bugdrop-hooks.config');
  const edited = readFileSync(file, 'utf8') + '# owner edit\n';
  writeFileSync(file, edited);
  const before = snapshot(root);
  expect(run(root, script, 'disable').status).toBe(1);
  expect(snapshot(root)).toEqual(before);
  expect(readFileSync(file, 'utf8')).toBe(edited);
});
