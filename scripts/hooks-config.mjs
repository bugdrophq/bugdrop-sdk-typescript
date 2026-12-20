import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { git, inventory } from './hooks/status.mjs';

const root = realpathSync(resolve(import.meta.dirname, '..'));
const contents = '# Managed by BugDrop SDK hooks:enable\n[core]\n\thooksPath = .githooks\n';

function current() {
  const [tree] = inventory(root);
  if (!tree || tree.root !== root || tree.state === 'skipped') {
    throw new Error(tree?.reason ?? 'Not a registered SDK checkout');
  }
  return tree;
}

function locations() {
  if (
    process.env.CI ||
    process.env.GIT_DIR ||
    process.env.GIT_COMMON_DIR ||
    process.env.GIT_WORK_TREE
  ) {
    throw new Error('Run from the SDK checkout without Git directory overrides or CI');
  }
  if (realpathSync(process.cwd()) !== root || !existsSync(join(root, '.git'))) {
    throw new Error('Expected the SDK checkout containing this command');
  }
  if (
    git(root, ['config', '--local', '--bool', '--get', 'extensions.worktreeConfig'], true) !==
    'true'
  ) {
    throw new Error('Repository worktree configuration is disabled');
  }
  const dir = git(root, ['rev-parse', '--absolute-git-dir']);
  // Git copies config.worktree to new worktrees. Match only this exact gitdir.
  const pattern = dir.split(sep).join('/');
  if (/[?*[\]\\\r\n]/.test(pattern) || pattern.endsWith('/')) {
    throw new Error('Cannot match this Git directory literally');
  }
  const config = join(dir, 'config.worktree');
  const file = pattern + '/bugdrop-hooks.config';
  for (const path of [config, file]) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) {
      throw new Error('Unsafe config file: ' + path);
    }
  }
  return { config, file, key: 'includeIf.gitdir:' + pattern + '.path' };
}

function include({ config, key }) {
  return git(root, ['config', '--file', config, '--no-includes', '-z', '--get-all', key], true);
}

function ownsFile(file) {
  return existsSync(file) && readFileSync(file, 'utf8') === contents;
}

function verify(target) {
  const tree = current();
  if (
    include(target) !== target.file + '\0' ||
    !ownsFile(target.file) ||
    tree.scope !== 'worktree' ||
    tree.path !== '.githooks' ||
    tree.origin !== 'file:' + target.file ||
    tree.state === 'user-managed'
  ) {
    throw new Error('Conflicting or edited Git hook settings. Inspect the worktree configuration.');
  }
}

// Always address config.worktree explicitly. Git's --worktree option can fall
// back to the shared config when the extension is disabled.
function remove(target) {
  if (include(target) !== target.file + '\0' || !ownsFile(target.file)) {
    throw new Error('Hook configuration changed. Leaving it intact.');
  }
  git(root, [
    'config',
    '--file',
    target.config,
    '--fixed-value',
    '--unset',
    target.key,
    target.file,
  ]);
  unlinkSync(target.file);
}

function enable(target) {
  writeFileSync(target.file, contents, { flag: 'wx', mode: 0o600 });
  let added = false;
  try {
    git(root, ['config', '--file', target.config, '--add', target.key, target.file]);
    added = true;
    verify(target);
    if (current().state !== 'enabled') throw new Error('Hooks did not become active');
  } catch (error) {
    if (added) remove(target);
    else if (ownsFile(target.file)) unlinkSync(target.file);
    throw error;
  }
}

function configure(action, dryRun) {
  const target = locations();
  const tree = current();
  if (include(target) !== undefined || existsSync(target.file)) {
    verify(target);
    if (action === 'disable') {
      remove(target);
      return 'Removed SDK hook settings for this checkout.';
    }
    if (tree.state !== 'enabled') throw new Error(tree.reason);
    return 'SDK hooks already enabled for this checkout.';
  }
  if (action === 'disable') return 'No managed worktree hooks to remove.';
  if (tree.state !== 'ready') throw new Error(tree.reason + '. No changes made.');
  if (dryRun) return 'Would configure .githooks only for ' + root;
  enable(target);
  return 'Enabled SDK hooks only for ' + root;
}

try {
  const [action, flag, ...extra] = process.argv.slice(2);
  if (
    extra.length ||
    !['enable', 'disable'].includes(action) ||
    (flag !== undefined && (action !== 'enable' || flag !== '--dry-run'))
  ) {
    throw new Error('Expected enable [--dry-run] or disable');
  }
  console.log(configure(action, flag === '--dry-run'));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
