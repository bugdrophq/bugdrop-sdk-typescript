import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createRepo } from './hook-worktrees';

const script = resolve('scripts/hooks-status.mjs');
let repo: ReturnType<typeof createRepo>;

beforeEach(() => {
  repo = createRepo();
});
afterEach(() => repo?.cleanup());

it('reports only the current checkout unless requested and preserves indexes, config and edits', () => {
  const { root, link, run, snapshot } = repo;
  const sibling = link('linked tree');
  const edited = join(sibling, 'notes');
  writeFileSync(edited, 'private edit');
  const before = [root, sibling].map(snapshot);
  const single = run(sibling, script);
  expect(single.status).toBe(0);
  expect(single.stdout).toContain('ready  linked-tree');
  expect(single.stdout).not.toContain('ready  primary');
  const all = run(root, script, '--all');
  expect(all.stdout).toContain('ready  primary');
  expect(all.stdout).toContain('ready  linked-tree');
  expect(run(root, script, '--all').stdout).toBe(all.stdout);
  expect([root, sibling].map(snapshot)).toEqual(before);
  expect(readFileSync(edited, 'utf8')).toBe('private edit');
});

it('keeps unavailable, locked, prunable and detached entries in the inventory', () => {
  const { root, link, git, run } = repo;
  link('snapshot', true);
  git(root, 'worktree', 'lock', link('reserved'));
  rmSync(link('removed'), { recursive: true });
  const unrelated = link('unavailable');
  writeFileSync(join(unrelated, '.git'), 'gitdir: missing\n');
  const result = run(root, script, '--all');
  expect(result.status).toBe(0);
  for (const reason of ['detached', 'locked', 'prunable', 'unavailable']) {
    expect(result.stdout).toContain('— ' + reason);
  }
});

it('distinguishes missing or changed hooks, stale tools and missing scripts', () => {
  const { root, git, run } = repo;
  const status = () => run(root, script).stdout;
  git(root, 'config', '--worktree', 'core.hooksPath', '.githooks');
  expect(status()).toContain('enabled  primary');
  writeFileSync(join(root, 'node_modules/knip/package.json'), '{"version":"old"}');
  expect(status()).toContain('broken  primary');
  expect(status()).toContain('stale knip');
  writeFileSync(join(root, 'package.json'), '{}');
  expect(status()).toContain('missing npm script');
  git(root, 'config', '--worktree', '--unset', 'core.hooksPath');
  const file = join(root, '.githooks/pre-push');
  writeFileSync(file, 'exit 1');
  expect(status()).toContain('modified .githooks/pre-push');
  chmodSync(file, 0o644);
  git(root, 'update-index', '--chmod=-x', '.githooks/pre-push');
  expect(status()).toContain('missing tracked executable');
  rmSync(join(root, '.githooks'), { recursive: true });
  expect(status()).toContain('needs-update');
});

it('honors disabled worktree config, inherited paths, empty overrides and default hooks', () => {
  const { root, git, run } = repo;
  const status = () => run(root, script).stdout;
  git(root, 'config', 'extensions.worktreeConfig', 'false');
  expect(status()).toContain('worktree configuration disabled');
  git(root, 'config', '--global', 'core.hooksPath', 'custom hooks');
  expect(status()).toContain('global "custom hooks"');
  git(root, 'config', '--local', 'core.hooksPath', '');
  expect(status()).toContain('local ""');
  git(root, 'config', '--local', '--unset', 'core.hooksPath');
  git(root, 'config', '--global', '--unset', 'core.hooksPath');
  writeFileSync(join(root, '.git/hooks/pre-commit'), 'exit 0');
  expect(status()).toContain('existing default hooks');
});
