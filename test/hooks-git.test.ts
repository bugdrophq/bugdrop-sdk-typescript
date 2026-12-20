import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { createRepo } from './hook-worktrees';

it('preserves partial staging and blocks a real push until tests pass', () => {
  const repo = createRepo();
  try {
    const { root, git, run, link, env } = repo;
    const cwd = link('development tree');
    const remote = join(root, '../remote.git');
    const invoke = (...args: string[]) => spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    git(root, 'init', '--bare', '-q', remote);
    git(cwd, 'push', '-q', remote, 'HEAD');
    const before = git(cwd, 'ls-remote', remote, 'refs/heads/development-tree');
    expect(before).not.toBe('');

    // Run the real staged checks. Keep the nested test command independent
    // of the outer Vitest process and its own Git fixtures.
    for (const tool of ['lint-staged', 'eslint', 'prettier']) {
      const bin = join(cwd, 'node_modules/.bin', tool);
      const installed = resolve('node_modules/.bin', tool);
      if (process.platform === 'win32') {
        writeFileSync(bin + '.cmd', '@call "' + installed + '.cmd" %*\r\n');
      } else {
        rmSync(bin);
        symlinkSync(installed, bin);
      }
    }
    writeFileSync(
      join(cwd, 'eslint.config.mjs'),
      "export default [{rules:{'no-unused-vars':'error'}}];"
    );
    const manifest = join(cwd, 'package.json');
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    pkg.scripts.test = 'node --test probe.js';
    writeFileSync(manifest, JSON.stringify(pkg));
    expect(run(cwd, 'scripts/hooks-config.mjs', 'enable').status).toBe(0);

    const file = join(cwd, 'probe.js');
    writeFileSync(file, 'const unused = 1;\n');
    git(cwd, 'add', 'probe.js');
    const index = git(cwd, 'write-tree');
    const good = 'console.log("ok");\n';
    writeFileSync(file, good);
    const rejected = invoke('commit', '-qm', 'invalid');
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr + rejected.stdout).toContain('no-unused-vars');
    expect(git(cwd, 'write-tree')).toBe(index);
    expect(readFileSync(file, 'utf8')).toBe(good);

    writeFileSync(file, 'throw new Error("intentional failure");\n');
    git(cwd, 'add', 'probe.js');
    git(cwd, 'commit', '-qm', 'failing test');
    const blocked = invoke('push', remote, 'HEAD');
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr + blocked.stdout).toContain('intentional failure');
    expect(git(cwd, 'ls-remote', remote, 'refs/heads/development-tree')).toBe(before);

    writeFileSync(file, good);
    git(cwd, 'add', 'probe.js');
    git(cwd, 'commit', '-qm', 'corrected');
    git(cwd, 'push', '-q', remote, 'HEAD');
    expect(git(cwd, 'ls-remote', remote, 'refs/heads/development-tree')).toContain(
      git(cwd, 'rev-parse', 'HEAD')
    );
  } finally {
    repo.cleanup();
  }
}, 60_000);
