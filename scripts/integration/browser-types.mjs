import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runtimeExports } from './runtime-exports.mjs';

// Compile in the isolated packed consumer, without workspace/test ambient declarations.
export async function checkBrowserTypes(directory, repository) {
  const source = `
import { BugDrop } from '@bugdrophq/bugdrop';
import { BugDropOptIn } from '@bugdrophq/bugdrop/opt-in';
declare global {
  interface Window {
    BugDrop?: { open(): void; registerFlow(name: string): void };
  }
}
window.BugDrop?.registerFlow('customer-owned');
void BugDrop.init;
void BugDropOptIn.init;
`;
  await writeFile(join(directory, 'browser-types.mts'), source);
  await compile(directory, repository, {
    compilerOptions: {
      strict: true,
      noEmit: true,
      skipLibCheck: false,
      target: 'ES2022',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      lib: ['ES2022', 'DOM'],
      types: [],
    },
    files: ['browser-types.mts'],
  });
  await checkAllEntryTypes(directory, repository);
}

async function checkAllEntryTypes(directory, repository) {
  const specs = Object.entries(runtimeExports);
  const esm = specs.map(
    ([name, [member]], i) => `import { ${member} as entry${i} } from '${name}'; void entry${i};`
  );
  const cjs = specs.map(
    ([name, [member]], i) => `import entry${i} = require('${name}'); void entry${i}.${member};`
  );
  await writeFile(join(directory, 'esm.mts'), esm.join('\n'));
  await writeFile(join(directory, 'cjs.cts'), cjs.join('\n'));
  for (const [module, files] of [
    ['NodeNext', ['esm.mts', 'cjs.cts']],
    ['ESNext', ['esm.mts']],
  ]) {
    const output = await compile(directory, repository, {
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: 'ES2022',
        module,
        moduleResolution: module === 'NodeNext' ? 'NodeNext' : 'Bundler',
        lib: ['ES2022', 'DOM'],
        types: ['node'],
        typeRoots: [join(repository, 'node_modules/@types')],
        listFiles: true,
      },
      files,
    });
    for (const entry of [
      'index',
      'opt-in',
      'server/index',
      'server/opt-in',
      'server/adapter',
      'server/node',
    ]) {
      const path = join(directory, 'node_modules/@bugdrophq/bugdrop/dist', entry);
      for (const ext of module === 'NodeNext' ? ['d.ts', 'd.cts'] : ['d.ts']) {
        assert.ok(
          output.split(/\r?\n/).includes(`${path}.${ext}`),
          `${module} resolution of ${entry}.${ext}`
        );
      }
    }
  }
  console.log('Packed declarations passed NodeNext ESM/CJS and Bundler ESM.');
}

async function compile(directory, repository, config) {
  const path = join(directory, 'tsconfig.json');
  await writeFile(path, JSON.stringify(config));
  return execFileSync(
    process.execPath,
    [join(repository, 'node_modules/typescript/bin/tsc'), '-p', path],
    {
      cwd: directory,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    }
  );
}
