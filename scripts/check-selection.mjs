import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import {
  audit,
  loader,
  pin,
  protectedAuthority,
  verifySelection,
} from './widget-release/selection.mjs';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const base = process.argv[2] || git('rev-parse', 'HEAD^').trim();
assert.match(base, /^[0-9a-f]{40}$/);
const source = git('show', base + ':' + loader);
const current = await readFile(loader, 'utf8');
const changed = git('diff', '--no-renames', '--name-only', '-z', base, 'HEAD')
  .split('\0')
  .filter(Boolean);
if (pin(source) !== pin(current) || changed.includes(audit)) {
  assert.deepEqual(changed.sort(), [audit, loader].sort(), 'Unexpected selection files');
  const record = git('show', 'HEAD:' + audit);
  const { request } = JSON.parse(record);
  assert.equal(request.base, base, 'Stale SDK base');
  const approval = await protectedAuthority().selection(request);
  verifySelection(
    source,
    { [loader]: current, [audit]: record },
    approval,
    Math.floor(Date.now() / 1000)
  );
}
