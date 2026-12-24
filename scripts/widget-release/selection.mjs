import assert from 'node:assert/strict';
import { sha256 } from '../integration/verified-script.mjs';
import { requireSha256, validateWidgetReleaseReceipt } from './receipt.mjs';

export const loader = 'packages/browser/src/loader.ts';
export const audit = '.github/widget-selection.json';
export const immutable = (digest) =>
  'https://widget.bugdrop.dev/widget.managed.' + requireSha256(digest) + '.js';
export function pin(source) {
  const matches = [
    ...source.matchAll(
      /\bDEFAULT_WIDGET_URL\s*=\s*['"]https:\/\/widget\.bugdrop\.dev\/widget\.managed\.([a-f0-9]{64})\.js['"]/g
    ),
  ];
  assert.equal(matches.length, 1, 'Expected one immutable default');
  return matches[0][1];
}

export function validateRequest(request) {
  assert.equal(request.event, 'workflow_dispatch', 'Expected a manual SDK dispatch');
  assert.equal(request.ref, 'refs/heads/main', 'Expected a manual SDK dispatch on main');
  assert.match(request.base, /^[a-f0-9]{40}$/);
  assert.match(request.run, /^[1-9]\d*$/);
  assert.match(request.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.notEqual(requireSha256(request.previousPin), requireSha256(request.digest));
}

export function verifyCanonical(request, plan, widget, hosted, canonical) {
  validateRequest(request);
  assert.ok(canonical, 'Missing canonical release provenance');
  assert.equal(plan.protocol, 'release-plan/v2');
  assert.equal(plan.repository, 'bugdrophq/bugdrop');
  assert.equal(plan.tag, 'v' + request.version);
  assert.match(plan.targetSha, /^[a-f0-9]{40}$/);
  assert.equal(sha256(widget), request.digest, 'Released bytes changed');
  assert.equal(sha256(hosted), request.digest, 'Hosted bytes changed');
}

// Trusted observations must come from an independently protected adapter.
// No dispatch field, environment supplied key or local fixture can enable it.
export function protectedAuthority() {
  throw new Error('Protected selection and release approvals are not provisioned');
}

export function selectedFiles(source, request, approval, now) {
  validateRequest(request);
  assert.equal(pin(source), request.previousPin, 'Stale pin');
  assert.deepEqual(approval.request, request, 'Different dispatch');
  assert.equal(approval.active, true);
  assert.match(approval.id, /^[a-f0-9]{64}$/);
  assert.ok(
    Number.isSafeInteger(approval.issued) &&
      Number.isSafeInteger(approval.expires) &&
      approval.issued <= now &&
      now < approval.expires &&
      approval.expires - approval.issued <= 86400,
    'Stale selection'
  );
  const receipt = validateWidgetReleaseReceipt(approval.host, request.digest);
  assert.equal(receipt.version, request.version);
  assert.ok(
    Date.parse(receipt.verifiedAt) <= now * 1000 &&
      Date.parse(receipt.verifiedAt) >= approval.issued * 1000,
    'Stale or future host receipt'
  );
  assert.equal(approval.historicalPathsUnchanged, true);
  assert.equal(approval.routesUnchanged, true);
  const next = source.replace(immutable(request.previousPin), immutable(request.digest));
  assert.equal(pin(next), request.digest);
  const record = { version: 1, request, approval: approval.id, loaderDigest: sha256(next) };
  return { [loader]: next, [audit]: JSON.stringify(record, null, 2) + '\n' };
}

export function verifySelection(source, files, approval, now) {
  const { request } = JSON.parse(files[audit]);
  assert.deepEqual(
    files,
    selectedFiles(source, request, approval, now),
    'Selection diff differs from approved patch'
  );
}

export function verifyHostHeaders(headers) {
  assert.match(headers.get('content-type') ?? '', /^application\/javascript(?:;|$)/i);
  const cache = headers.get('cache-control') ?? '';
  // Require the public immutable hosting profile, in any order. Extra or
  // conflicting cache directives cannot be interpreted as proof of freshness.
  const directives = cache
    .toLowerCase()
    .split(',')
    .map((item) => item.trim());
  assert.ok(
    directives.length === 3 &&
      directives.includes('public') &&
      directives.includes('immutable') &&
      directives.some((item) => /^max-age=[1-9]\d*$/.test(item)),
    'Expected public immutable caching with a positive max-age'
  );
}
