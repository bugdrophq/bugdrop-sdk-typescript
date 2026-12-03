import { execFileSync } from 'node:child_process';

export const runtimeExports = {
  '@bugdrophq/bugdrop': ['BugDrop', 'function'],
  '@bugdrophq/bugdrop/opt-in': ['BugDropOptIn', 'function'],
  '@bugdrophq/bugdrop/server': ['BugDrop', 'function'],
  '@bugdrophq/bugdrop/server/opt-in': ['BugDropOptIn', 'function'],
  '@bugdrophq/bugdrop/server/adapter': ['createCapabilityHandler', 'function'],
  '@bugdrophq/bugdrop/server/node': ['createNodeCapabilityHandler', 'function'],
};

export function checkRuntimeExports(directory) {
  const node = (options, source) =>
    execFileSync(process.execPath, ['--input-type=module', ...options, '--eval', source], {
      cwd: directory,
      stdio: 'inherit',
    });
  const setup = `
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    import { join } from 'node:path';
    const require = createRequire(join(process.cwd(), 'package.json'));
    const entries = Object.entries(${JSON.stringify(runtimeExports)});
  `;
  node(
    [],
    setup +
      `
    for (const [name, [member, type]] of entries) {
      assert.equal(typeof (await import(name))[member], type, name);
      assert.equal(typeof require(name)[member], type, name);
    }
  `
  );
  node(
    ['--conditions=browser'],
    setup +
      `
    for (const [name] of entries.slice(2)) {
      await assert.rejects(import(name), /cannot be imported into browser code/);
      assert.throws(() => require(name), /cannot be imported into browser code/);
    }
  `
  );
  console.log(`All six packed ESM and CJS entry points passed on Node ${process.version}.`);
}
