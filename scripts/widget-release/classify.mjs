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

// Only positively identified documentation-only changes may take this narrow path.
// A changed source, dependency, build, manifest or unknown archive file needs more proof.
export function classify(previous, candidate, paths) {
  if (previous.pin !== candidate.pin) return 'selection';
  const names = new Set([...Object.keys(previous.files), ...Object.keys(candidate.files)]);
  const changed = [...names].filter((name) => previous.files[name] !== candidate.files[name]);
  if (
    changed.some((name) => name !== 'package/README.md') ||
    paths.some((path) => !['README.md', 'packages/browser/README.md'].includes(path))
  )
    return 'delivery';
  return 'integration';
}
