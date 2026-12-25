import { execFileSync } from 'node:child_process';
import { mkdtemp, cp, symlink, readFile, writeFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { packSdk } from '../integration/pack-sdk.mjs';
import { inspectArchive } from './classify.mjs';

// Only run in unprivileged preparation. Rebuild clean sources twice with the
// same locked toolchain so versioned bundles, chunks and maps remain covered.
export async function rebuild(version) {
  const cwd = await mkdtemp(join(tmpdir(), 'sdk-reference-'));
  try {
    for (const path of ['package.json', 'tsconfig.base.json', 'packages'])
      await cp(path, join(cwd, path), {
        recursive: true,
        filter: (source) => !/(^|\/)(node_modules|dist)$/.test(source),
      });
    await symlink(resolve('node_modules'), join(cwd, 'node_modules'), 'dir');
    const manifest = join(cwd, 'packages/browser/package.json');
    const pkg = JSON.parse(await readFile(manifest));
    pkg.version = version;
    await writeFile(manifest, JSON.stringify(pkg, null, 2) + '\n');
    execFileSync('npm', ['run', 'build', '--workspace=@bugdrophq/bugdrop'], { cwd, stdio: 'pipe' });
    return inspectArchive(join(cwd, packSdk(cwd, cwd).filename));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
