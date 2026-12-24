import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  immutable,
  loader,
  pin,
  protectedAuthority,
  selectedFiles,
  validateRequest,
  verifyCanonical,
} from './widget-release/selection.mjs';

const sdk = 'bugdrophq/bugdrop-sdk-typescript',
  widget = 'bugdrophq/bugdrop';
const env = process.env;
assert.equal(env.GITHUB_REPOSITORY, sdk);
const request = {
  event: env.GITHUB_EVENT_NAME,
  ref: env.GITHUB_REF,
  base: env.SDK_BASE,
  run: env.GITHUB_RUN_ID,
  previousPin: env.PREVIOUS_PIN,
  version: env.WIDGET_VERSION,
  digest: env.WIDGET_DIGEST,
};
validateRequest(request);
assert.equal(request.base, env.GITHUB_SHA);
const source = await readFile(loader, 'utf8');
assert.equal(pin(source), request.previousPin);
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', timeout: 45000 });
function current() {
  assert.equal(
    gh('api', 'repos/' + sdk + '/commits/main', '--jq', '.sha').trim(),
    request.base,
    'Stale SDK base'
  );
  const changes = JSON.parse(
    gh('api', '--paginate', '--slurp', 'repos/' + sdk + '/pulls?state=open&base=main&per_page=100')
  ).flat();
  for (const pr of changes) {
    const paths = gh(
      'api',
      '--paginate',
      'repos/' + sdk + '/pulls/' + pr.number + '/files',
      '--jq',
      '.[].filename'
    ).split('\n');
    assert.ok(
      !paths.includes(loader) && !paths.includes('.github/widget-selection.json'),
      'Concurrent selection'
    );
  }
}
current();
const dir = await mkdtemp(join(tmpdir(), 'widget-release-'));
const tag = 'v' + request.version;
const name = 'widget.' + tag + '.js';
const release = JSON.parse(
  gh('release', 'view', tag, '--repo', widget, '--json', 'isDraft,isPrerelease,assets,tagName')
);
assert.equal(release.tagName, tag);
assert.ok(!release.isDraft && !release.isPrerelease);
const evidence = 'attestation.intoto.jsonl',
  manifest = 'final-release-plan.json';
for (const file of [name, evidence, manifest]) {
  assert.equal(
    release.assets.filter((a) => a.name === file).length,
    1,
    'Missing canonical release provenance'
  );
  gh('release', 'download', tag, '--repo', widget, '--dir', dir, '--pattern', file);
}
const plan = JSON.parse(await readFile(join(dir, manifest)));
assert.match(plan.controllerSha, /^[0-9a-f]{40}$/);
assert.match(plan.targetSha, /^[0-9a-f]{40}$/);
for (const file of [name, manifest]) {
  gh(
    'attestation',
    'verify',
    join(dir, file),
    '--bundle',
    join(dir, evidence),
    '--repo',
    widget,
    '--signer-workflow',
    widget + '/.github/workflows/deploy.yml',
    '--signer-digest',
    plan.controllerSha,
    '--source-digest',
    plan.controllerSha,
    '--source-ref',
    'refs/heads/main',
    '--cert-oidc-issuer',
    'https://token.actions.githubusercontent.com',
    '--deny-self-hosted-runners',
    '--predicate-type',
    'https://slsa.dev/provenance/v1'
  );
}
const unified = 'f530202ec548ef3b7d6f6856b02c4fe317a77677';
const base = gh(
  'api',
  'repos/' + widget + '/compare/' + unified + '...' + plan.targetSha,
  '--jq',
  '.merge_base_commit.sha'
).trim();
assert.equal(base, unified, 'Missing canonical release provenance');
const response = await fetch(immutable(request.digest), {
  redirect: 'error',
  cache: 'no-store',
  signal: AbortSignal.timeout(20000),
});
assert.equal(response.status, 200);
assert.match(response.headers.get('cache-control') ?? '', /\bimmutable\b/i);
verifyCanonical(
  request,
  plan,
  await readFile(join(dir, name)),
  Buffer.from(await response.arrayBuffer()),
  base === unified
);
current();
if (env.PREPARE_PATCH === 'true') {
  const approval = await protectedAuthority().selection(request);
  const files = selectedFiles(source, request, approval, Math.floor(Date.now() / 1000));
  const git = (args, input) =>
    execFileSync('git', args, {
      env: { ...env, GIT_INDEX_FILE: join(dir, 'index') },
      input,
      encoding: 'utf8',
    });
  git(['read-tree', request.base]);
  for (const [path, text] of Object.entries(files)) {
    const blob = git(['hash-object', '-w', '--stdin'], text).trim();
    git(['update-index', '--add', '--cacheinfo', '100644', blob, path]);
  }
  current();
  await writeFile('selection.patch', git(['diff', '--cached', '--no-ext-diff', request.base]), {
    flag: 'wx',
  });
}
console.log('Verified Widget release and immutable host. No SDK or npm changes.');
