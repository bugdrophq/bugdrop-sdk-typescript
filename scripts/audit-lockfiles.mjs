import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const root = resolve(import.meta.dirname, '..');
const lockfiles = ['package-lock.json', 'examples/hosted-fixture/package-lock.json'];
const severities = ['info', 'low', 'moderate', 'high', 'critical'];

function checkInventory() {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((path) => /(^|\/)(package-lock|npm-shrinkwrap)\.json$/.test(path));
  const problems = [];
  for (const path of tracked) {
    if (!lockfiles.includes(path)) problems.push(`Unregistered npm lockfile: ${path}`);
  }
  for (const path of lockfiles) {
    if (!tracked.includes(path)) problems.push(`Not tracked: ${path}`);
    const absolute = resolve(root, path);
    if (!lstatSync(absolute, { throwIfNoEntry: false })?.isFile()) {
      problems.push(`Missing or invalid lockfile: ${path}`);
    }
    // npm gives shrinkwrap priority, even if it is untracked.
    const other = path.endsWith('npm-shrinkwrap.json')
      ? 'package-lock.json'
      : 'npm-shrinkwrap.json';
    if (existsSync(resolve(dirname(absolute), other))) {
      problems.push(`Ambiguous lockfiles: ${path} and ${other}`);
    }
  }
  if (problems.length) throw new Error(problems.join('\n'));
}

// npm audit can report zero for a truncated tree with no resolved packages.
function checkProject(path, cwd) {
  const manifest = JSON.parse(readFileSync(resolve(cwd, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(resolve(root, path), 'utf8'));
  const project = lock?.packages?.[''];
  if (!project || ![2, 3].includes(lock.lockfileVersion)) {
    throw new Error('Expected a lockfile with a root package (version 2 or 3)');
  }
  for (const section of ['dependencies', 'devDependencies']) {
    const declared = manifest[section] ?? {};
    if (!isDeepStrictEqual(declared, project[section] ?? {})) {
      throw new Error(`Lockfile ${section} differ from package.json`);
    }
    for (const name of Object.keys(declared)) {
      if (!lock.packages[`node_modules/${name}`]) {
        throw new Error(`Missing locked dependency ${name}`);
      }
    }
  }
}

function audit(path) {
  const cwd = dirname(resolve(root, path));
  checkProject(path, cwd);
  const args = [
    'audit',
    '--json',
    '--package-lock-only',
    '--include=dev',
    '--audit-level=moderate',
  ];
  const cli = process.env.npm_execpath;
  const result = spawnSync(cli ? process.execPath : 'npm', cli ? [cli, ...args] : args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`npm terminated by ${result.signal}`);
  const report = JSON.parse(result.stdout);
  const counts = report?.metadata?.vulnerabilities;
  if (
    report?.error ||
    !counts ||
    [...severities, 'total'].some((key) => !Number.isSafeInteger(counts[key]) || counts[key] < 0) ||
    severities.reduce((sum, key) => sum + counts[key], 0) !== counts.total
  ) {
    throw new Error(`npm audit failed to return valid counts (exit ${result.status})`);
  }

  const summary = severities.map((key) => `${key}=${counts[key]}`).join(' ');
  console.log(`${path}: total=${counts.total} ${summary} exit=${result.status}`);
  if (counts.total > 0) {
    console.log(`Run npm audit in ${dirname(path)} for details.`);
  }
  return result.status === 0 && counts.moderate + counts.high + counts.critical === 0;
}

try {
  checkInventory();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

for (const path of lockfiles) {
  try {
    if (!audit(path)) process.exitCode = 1;
  } catch (error) {
    console.error(`${path}: ${error.message}`);
    process.exitCode = 1;
  }
}
