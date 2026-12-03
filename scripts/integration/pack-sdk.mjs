import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

export function packSdk(repository, destination) {
  const result = execFileSync(
    'npm',
    [
      'pack',
      '--workspace=@bugdrophq/bugdrop',
      '--json',
      '--ignore-scripts',
      '--pack-destination',
      destination,
    ],
    { cwd: repository, encoding: 'utf8' }
  );
  const packs = JSON.parse(result);
  assert.equal(packs.length, 1);
  return packs[0];
}
