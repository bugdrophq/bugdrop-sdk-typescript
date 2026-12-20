import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function createRepo() {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'sdk hooks ')));
  const root = join(sandbox, 'primary');
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(sandbox, 'global'),
    CI: '',
  };
  function git(cwd: string, ...args: string[]) {
    return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  }
  function run(cwd: string, ...args: string[]) {
    return spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8' });
  }
  function tools(cwd: string) {
    const modules = join(cwd, 'node_modules');
    mkdirSync(join(modules, '.bin'), { recursive: true });
    for (const name of ['typescript', 'vitest', 'knip', 'lint-staged', 'prettier', 'eslint']) {
      const bin = name === 'typescript' ? 'tsc' : name;
      const file = join(modules, '.bin', process.platform === 'win32' ? bin + '.cmd' : bin);
      writeFileSync(file, process.platform === 'win32' ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n', {
        mode: 0o755,
      });
      mkdirSync(join(modules, name));
      copyFileSync(join('node_modules', name, 'package.json'), join(modules, name, 'package.json'));
    }
  }
  function link(name: string, detached = false) {
    const path = join(sandbox, name);
    git(
      root,
      'worktree',
      'add',
      '-q',
      ...(detached ? ['--detach'] : ['-b', name.replaceAll(' ', '-')]),
      path,
      'HEAD'
    );
    tools(path);
    return path;
  }
  function snapshot(cwd: string) {
    const dir = git(cwd, 'rev-parse', '--absolute-git-dir');
    return ['HEAD', 'index', 'config', 'config.worktree'].map((file) => {
      try {
        return readFileSync(join(dir, file));
      } catch {
        return null;
      }
    });
  }

  git(sandbox, 'init', '-q', '-b', 'primary', root);
  git(root, 'config', 'core.autocrlf', 'false');
  git(root, 'config', 'user.name', 'SDK Test');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'extensions.worktreeConfig', 'true');
  mkdirSync(join(root, '.githooks'));
  for (const name of ['pre-commit', 'pre-push']) {
    const path = join(root, '.githooks', name);
    copyFileSync(join('.githooks', name), path);
    chmodSync(path, 0o755);
  }
  mkdirSync(join(root, 'scripts/hooks'), { recursive: true });
  for (const file of [
    'hooks-config.mjs',
    'hooks/status.mjs',
    'hooks-status.mjs',
    'install-git-hooks.mjs',
  ]) {
    copyFileSync(join('scripts', file), join(root, 'scripts', file));
  }
  copyFileSync('package.json', join(root, 'package.json'));
  git(root, 'add', '-f', 'package.json', '.githooks', 'scripts');
  git(root, 'update-index', '--chmod=+x', '.githooks/pre-commit', '.githooks/pre-push');
  git(root, 'commit', '-qm', 'fixture');
  tools(root);
  return {
    root,
    git,
    run,
    link,
    snapshot,
    env,
    cleanup: () => rmSync(sandbox, { recursive: true, force: true }),
  };
}
