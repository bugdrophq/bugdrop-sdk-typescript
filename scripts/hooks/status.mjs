import { spawnSync } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from 'node:fs';
import { join, normalize } from 'node:path';

const hooks = ['pre-commit', 'pre-push'];
const tools = ['eslint', 'prettier', 'lint-staged', 'knip', 'typescript', 'vitest'];

export function git(cwd, args, allowMissing = false) {
  const result = spawnSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (allowMissing && result.status === 1 && !result.stderr) return undefined;
  if (result.status !== 0) throw new Error(result.stderr.trim() || 'Git command failed');
  return result.stdout.replace(/\r?\n$/, '');
}

function parseTree(record) {
  const fields = new Map(
    record.split('\0').map((field) => {
      const end = field.indexOf(' ');
      return end < 0 ? [field, ''] : [field.slice(0, end), field.slice(end + 1)];
    })
  );
  return {
    root: normalize(fields.get('worktree')),
    head: fields.get('HEAD'),
    branch: fields.get('branch')?.replace(/^refs\/heads\//, ''),
    skip: ['bare', 'prunable', 'locked', 'detached'].find((key) => fields.has(key)),
  };
}

function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function readPackage(path) {
  return JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'));
}

function missingRequirements(root) {
  const directory = join(root, '.githooks');
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return 'missing .githooks';
  const entries = git(root, ['ls-files', '--stage', '-z', '--', '.githooks']).split('\0');
  for (const name of hooks) {
    const file = join(directory, name);
    const tracked = entries.some(
      (line) => line.startsWith('100755 ') && line.endsWith(' 0\t.githooks/' + name)
    );
    if (!tracked || !lstatSync(file, { throwIfNoEntry: false })?.isFile() || !executable(file)) {
      return `missing tracked executable .githooks/${name}`;
    }
    if (
      git(root, ['cat-file', 'blob', 'HEAD:.githooks/' + name]) !==
      readFileSync(file, 'utf8').replace(/\n$/, '')
    ) {
      return `modified .githooks/${name}`;
    }
  }
  if (readdirSync(directory).some((name) => !hooks.includes(name))) {
    return 'unexpected files in .githooks';
  }
  const pkg = readPackage(root);
  for (const script of [
    'lint:staged',
    'typecheck',
    'test',
    'knip:all',
    'knip',
    'knip:production',
  ]) {
    if (!pkg.scripts?.[script]) return `missing npm script ${script}`;
  }
  for (const tool of tools) {
    const bin = tool === 'typescript' ? 'tsc' : tool;
    const modules = join(root, 'node_modules');
    const command = process.platform === 'win32' ? bin + '.cmd' : bin;
    if (
      !executable(join(modules, '.bin', command)) ||
      !pkg.devDependencies?.[tool] ||
      readPackage(join(modules, tool)).version !== pkg.devDependencies[tool]
    ) {
      return `missing or stale ${tool}, run npm ci`;
    }
  }
}

function inspect(tree, common) {
  const { root, skip } = tree;
  if (skip === 'bare' || skip === 'prunable') return { state: 'skipped', reason: skip };
  if (
    realpathSync(git(root, ['rev-parse', '--show-toplevel'])) !== realpathSync(root) ||
    realpathSync(git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])) !== common
  ) {
    return { state: 'skipped', reason: 'unrelated checkout' };
  }

  const values = git(
    root,
    ['config', '-z', '--show-scope', '--show-origin', '--get-all', 'core.hooksPath'],
    true
  );
  const settings = values?.split('\0').slice(0, -1) ?? [];
  const [scope, origin, path] = settings.slice(-3);
  const details = { scope: scope ?? 'default', origin, path: path ?? join(common, 'hooks') };
  if (skip || !tree.branch) return { ...details, state: 'skipped', reason: skip ?? 'no branch' };
  if (settings.length > 3 || (path !== undefined && path !== '.githooks')) {
    return { ...details, state: 'user-managed', reason: 'existing hooksPath' };
  }
  if (
    path === undefined &&
    existsSync(details.path) &&
    readdirSync(details.path).some((name) => !name.endsWith('.sample'))
  ) {
    return { ...details, state: 'user-managed', reason: 'existing default hooks' };
  }
  const missing = missingRequirements(root);
  if (missing) return { ...details, state: path ? 'broken' : 'needs-update', reason: missing };
  if (path) return { ...details, state: 'enabled', reason: 'SDK hooks active' };
  if (
    git(root, ['config', '--local', '--bool', '--get', 'extensions.worktreeConfig'], true) !==
    'true'
  ) {
    return { ...details, state: 'skipped', reason: 'worktree configuration disabled' };
  }
  return { ...details, state: 'ready', reason: 'SDK hooks available' };
}

export function inventory(cwd, all = false) {
  const current = realpathSync(git(cwd, ['rev-parse', '--show-toplevel']));
  const common = realpathSync(
    git(current, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  );
  const trees = git(current, ['worktree', 'list', '--porcelain', '-z'])
    .split('\0\0')
    .filter(Boolean)
    .map(parseTree);
  return trees
    .filter((tree) => all || tree.root === current)
    .map((tree) => {
      try {
        return { ...tree, ...inspect(tree, common) };
      } catch (error) {
        return { ...tree, state: 'skipped', reason: 'unavailable: ' + error.message };
      }
    });
}
