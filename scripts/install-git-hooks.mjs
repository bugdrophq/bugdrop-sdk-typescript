import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');

function git(...args) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf8' });
}

function installHooks() {
  if (process.env.CI || !existsSync(join(root, '.git'))) return;

  const top = git('rev-parse', '--show-toplevel');
  if (top.status !== 0 || realpathSync(top.stdout.trim()) !== realpathSync(root)) return;

  // A configured path, even an inherited or deliberately empty one, is the user's choice.
  const configured = git('config', '--get', 'core.hooksPath');
  if (configured.status !== 1) {
    if (configured.stdout.trim() !== '.githooks') {
      console.log('Preserving existing Git hook configuration. See Development in README.md.');
    }
    return;
  }

  // Local repository config also affects linked worktrees on other branches.
  const trees = git('worktree', 'list', '--porcelain');
  if (trees.status !== 0 || trees.stdout.match(/^worktree /gm)?.length !== 1) {
    console.log('Skipping shared worktree configuration. See Development in README.md.');
    return;
  }

  const directory = git('rev-parse', '--git-path', 'hooks');
  if (directory.status !== 0) return;
  const hooks = resolve(root, directory.stdout.trim());
  if (existsSync(hooks) && readdirSync(hooks).some((name) => !name.endsWith('.sample'))) {
    console.log('Preserving existing Git hooks. See Development in README.md.');
    return;
  }

  const result = git('config', '--local', 'core.hooksPath', '.githooks');
  if (result.status !== 0) throw new Error('Unable to configure SDK Git hooks: ' + result.stderr);
}

installHooks();
