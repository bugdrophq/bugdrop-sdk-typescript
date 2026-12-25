import { isDeepStrictEqual } from 'node:util';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { sha256 } from '../integration/verified-script.mjs';
import { pin } from './selection.mjs';

export function inspectArchive(archive) {
  const read = (...args) => execFileSync('tar', args, { maxBuffer: 16777216 });
  const names = read('-tzf', archive).toString().trim().split('\n');
  assert.equal(new Set(names).size, names.length);
  const files = {};
  const defaults = [];
  for (const name of names) {
    assert.match(name, /^package\/[\w./-]+$/);
    assert.ok(!name.includes('..'));
    const bytes = read('-xOzf', archive, name);
    files[name] = sha256(bytes);
    if (/^package\/dist\/[^/]+\.(?:c?js)$/.test(name)) {
      const text = bytes.toString();
      if (text.includes('DEFAULT_WIDGET_URL')) defaults.push([name, pin(text)]);
    }
  }
  const previous = defaults[0]?.[1];
  assert.ok(
    previous && defaults.every(([, digest]) => digest === previous),
    'Inconsistent compiled pin'
  );
  for (const entry of ['index', 'opt-in'])
    assert.ok(defaults.some(([name]) => name === 'package/dist/' + entry + '.cjs'));
  assert.ok(
    defaults.some(([name]) => name.endsWith('.js')),
    'Missing ESM pin'
  );
  return { files, pin: previous };
}

const manifest = 'packages/browser/package.json';
const lock = 'package-lock.json';
const docs = ['README.md', 'packages/browser/README.md'];

function matches(actual, reference) {
  if (actual.pin !== reference.pin) return false;
  const withoutReadme = ({ files }) =>
    Object.fromEntries(Object.entries(files).filter(([name]) => name !== 'package/README.md'));
  return isDeepStrictEqual(withoutReadme(actual), withoutReadme(reference));
}

// A version-only change affects generated JS, maps and chunk names. Require
// complete reference inventories, never exempt those files by pattern.
export function classify(previous, candidate, paths, proof) {
  if (previous.pin !== candidate.pin) return 'selection';
  const other = paths.filter((path) => !docs.includes(path)).sort();
  if (!other.length && matches(previous, candidate)) return 'integration';
  if (!proof || !isDeepStrictEqual(other, [lock, manifest])) return 'delivery';
  const { version, next, before, after } = proof;
  const expected = structuredClone(before);
  const workspace = expected[lock].packages['packages/browser'];
  if (expected[manifest].version !== version || workspace.version !== version || next === version)
    return 'delivery';
  expected[manifest].version = workspace.version = next;
  if (
    !isDeepStrictEqual(expected, after) ||
    !matches(previous, proof.previous) ||
    !matches(candidate, proof.candidate)
  )
    return 'delivery';
  return 'integration';
}
