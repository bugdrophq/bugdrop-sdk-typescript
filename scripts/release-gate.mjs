import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sha256 } from './integration/verified-script.mjs';
import { classify, inspectArchive } from './widget-release/classify.mjs';
import { verifyQualification } from './widget-release/qualification.mjs';
import {
  pin,
  loader,
  protectedAuthority,
  audit,
  verifySelection,
  immutable,
} from './widget-release/selection.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const env = process.env;
const sdkSha = env.GITHUB_SHA;
assert.match(sdkSha, /^[0-9a-f]{40}$/);
assert.equal(git('rev-parse', 'HEAD'), sdkSha);
assert.equal(env.GITHUB_REF, 'refs/heads/main');
assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
const proof = JSON.parse(await readFile(process.argv[2]));
const archive = process.argv[3];
const archiveDigest = sha256(await readFile(archive));
assert.equal(archiveDigest, env.SDK_SHA);
const packed = inspectArchive(archive);
assert.equal(packed.pin, pin(await readFile(loader, 'utf8')));
const candidate = { sdkSha, sdkVersion: env.VERSION, archiveDigest, widgetDigest: packed.pin };
for (const [result, version, digest] of [
  [proof.candidate, env.VERSION, archiveDigest],
  [proof.previous, env.PREVIOUS_VERSION, proof.previous.digest],
]) {
  assert.equal(result.version, version);
  assert.equal(result.digest, digest);
  assert.equal(result.kind, 'widget-release-qualification');
  assert.equal(result.resolution, 'default');
  assert.deepEqual(
    result.entries.map((entry) => entry.entry),
    ['classic', 'optIn']
  );
  assert.equal(result.widget.url, immutable(result.widget.sha256));
}
assert.equal(proof.candidate.widget.sha256, packed.pin);
const previousPin = proof.previous.widget.sha256;
const prior = await fetch(
  'https://registry.npmjs.org/@bugdrophq/bugdrop/-/bugdrop-' + env.PREVIOUS_VERSION + '.tgz',
  { redirect: 'error', signal: AbortSignal.timeout(20000) }
);
assert.equal(prior.status, 200);
const bytes = Buffer.from(await prior.arrayBuffer());
assert.equal(sha256(bytes), proof.previous.digest);
const temp = await mkdtemp(join(tmpdir(), 'prior-'));
try {
  const file = join(temp, 'prior.tgz');
  await writeFile(file, bytes);
  const previous = inspectArchive(file);
  assert.equal(previous.pin, previousPin);
  const authority = protectedAuthority();
  const baseline = await authority.verifiedPublicRelease(
    env.PREVIOUS_VERSION,
    proof.previous.digest
  );
  assert.match(baseline.commit, /^[0-9a-f]{40}$/);
  assert.equal(baseline.archiveDigest, proof.previous.digest);
  git('merge-base', '--is-ancestor', baseline.commit, sdkSha);
  const paths = git('diff', '--no-renames', '--name-only', baseline.commit, sdkSha)
    .split('\n')
    .filter(Boolean);
  const manifests = (commit) =>
    Object.fromEntries(
      ['packages/browser/package.json', 'package-lock.json'].map((path) => [
        path,
        JSON.parse(git('show', commit + ':' + path)),
      ])
    );
  const change = classify(
    previous,
    packed,
    paths,
    proof.rebuilt && {
      previous: proof.rebuilt.previous,
      candidate: proof.rebuilt.candidate,
      before: manifests(baseline.commit),
      after: manifests(sdkSha),
      version: env.PREVIOUS_VERSION,
      next: env.VERSION,
    }
  );
  if (!baseline.unified) assert.equal(change, 'selection', 'First unified SDK requires adoption');
  const exact = { ...candidate, previousPin, change };
  if (change === 'selection') {
    const record = await readFile(audit, 'utf8');
    const { request } = JSON.parse(record);
    assert.equal(request.previousPin, previousPin);
    assert.equal(request.digest, packed.pin);
    assert.match(request.base, /^[a-f0-9]{40}$/);
    git('merge-base', '--is-ancestor', request.base, sdkSha);
    const approval = await authority.selection(request);
    assert.equal(approval.reviewedTree, git('rev-parse', sdkSha + '^{tree}'));
    verifySelection(
      git('show', request.base + ':' + loader) + '\n',
      { [loader]: await readFile(loader, 'utf8'), [audit]: record },
      approval,
      Math.floor(Date.now() / 1000)
    );
  }
  if (change !== 'integration') {
    const { observed, trust } = await authority.qualification(exact);
    verifyQualification(env.QUALIFICATION, exact, observed, trust, Math.floor(Date.now() / 1000));
  }
  const current = await authority.publication(exact, env.GITHUB_RUN_ID);
  assert.deepEqual(current.candidate, exact);
  assert.equal(current.approved, true);
  assert.equal(current.main, sdkSha);
  assert.ok(current.expires > Math.floor(Date.now() / 1000));
} finally {
  await rm(temp, { recursive: true, force: true });
}
