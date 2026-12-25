import { existsSync } from 'node:fs';
import { audit } from '../../scripts/widget-release/selection.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  installBrowserArchive,
  installConsumer,
} from '../../scripts/integration/packed-consumer.mjs';
import { sha256 } from '../../scripts/integration/verified-script.mjs';

export const repository = resolve(import.meta.dirname, '../..');
export const publishedPin = 'ade0221c97c51cc1b9cd28584a4b1b5577d9be1c02218b0739b5563f12fb7ab0';
const record = join(repository, audit);
export const candidatePin = existsSync(record)
  ? JSON.parse(await readFile(record, 'utf8')).request.digest
  : publishedPin;
export const baselinePin = process.env.BUGDROP_BASELINE_030_TARBALL ? publishedPin : candidatePin;
const publishedArchive = '2dee87066238e4363288403669cd406c67642eacb769b218cdf135de9f395fad';
const sdk = '@bugdrophq/bugdrop';

export async function baseline(t) {
  const archive = process.env.BUGDROP_BASELINE_030_TARBALL;
  const consumer = archive
    ? await installBrowserArchive(archive, publishedArchive, sdk)
    : await installConsumer(repository);
  t.after(() => consumer.close());
  if (archive) assert.equal(consumer.versions.browser, '0.3.0');
  t.diagnostic(archive ? 'Verified public 0.3.0 archive' : 'Local pack only');
  return consumer;
}

function packagePath(consumer) {
  return join(consumer.directory, 'node_modules', sdk);
}

export async function inventory(consumer) {
  const root = packagePath(consumer);
  const files = await readdir(root, { recursive: true, withFileTypes: true });
  const result = {};
  for (const file of files) {
    if (file.isDirectory()) continue;
    assert.ok(file.isFile());
    const path = join(file.parentPath, file.name);
    result[path.slice(root.length + 1)] = sha256(await readFile(path));
  }
  return result;
}

// Repack a disposable installed copy, including all cumulative changes. Never run its scripts.
export async function repack(t, consumer, edits) {
  const temp = await mkdtemp(join(tmpdir(), 'sdk-repack-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const cwd = join(temp, 'package');
  await cp(packagePath(consumer), cwd, { recursive: true });
  for (const [file, edit] of Object.entries(edits)) {
    const path = join(cwd, file);
    const before = await readFile(path, 'utf8');
    const after = edit(before);
    assert.notEqual(before, after, file);
    await writeFile(path, after);
  }
  const [packed] = JSON.parse(
    execFileSync(
      'npm',
      ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', temp],
      { cwd, encoding: 'utf8' }
    )
  );
  const archive = join(temp, packed.filename);
  const digest = sha256(await readFile(archive));
  t.diagnostic(`Repacked ${Object.keys(edits).join(', ')}: ${digest}`);
  const candidate = await installBrowserArchive(archive, digest, sdk);
  t.after(() => candidate.close());
  return { consumer: candidate, digest };
}
