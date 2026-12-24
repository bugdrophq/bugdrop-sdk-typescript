import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { sha256 } from '../integration/verified-script.mjs';
import { requireSha256 } from './receipt.mjs';

const controller = 'web/main/qualification-v1';
const checks = {
  selection: [
    'sdk-ci',
    'packed-default',
    'previous-default',
    'selection',
    'paired',
    'delivery',
    'readback',
    'shutdown',
  ],
  delivery: ['sdk-ci', 'packed-default', 'paired', 'delivery', 'readback', 'shutdown'],
};
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

// The observations and key here belong to the protected adapter. Only the
// compact record comes from dispatch. Its signed body must match byte for byte.
export function verifyQualification(compact, candidate, observed, trust, now) {
  assert.ok(typeof compact === 'string' && compact.length <= 8192);
  const { change, widgetDigest, previousPin, sdkSha, sdkVersion, archiveDigest } = candidate;
  assert.equal(change, widgetDigest === previousPin ? 'delivery' : 'selection');
  const { issued, expires, approval, run, widgetVersion, widgetSha, privateCommitment, supported } =
    observed;
  assert.ok(
    Number.isSafeInteger(issued) &&
      Number.isSafeInteger(expires) &&
      issued <= now &&
      now < expires &&
      expires - issued <= 86400
  );
  for (const value of [approval, run, archiveDigest, privateCommitment, widgetDigest, previousPin])
    requireSha256(value);
  for (const sha of [sdkSha, widgetSha]) assert.match(sha, /^[a-f0-9]{40}$/);
  assert.ok(
    Array.isArray(supported) &&
      supported.includes(sdkVersion) &&
      new Set(supported).size === supported.length
  );
  for (const version of [sdkVersion, widgetVersion, ...supported]) assert.match(version, stable);
  const expected = {
    scope: change === 'selection' ? 'sdk-adoption' : 'sdk-package',
    version: 1,
    approval,
    run,
    issued,
    expires,
    success: true,
    cleanup: true,
    supported,
    checks: checks[change],
    widgetSha,
    widgetVersion,
    widgetDigest,
    previousPin,
    change,
    sdkSha,
    sdkVersion,
    archiveDigest,
    privateCommitment,
    controller,
    environment: 'isolated-preview',
  };
  // PR 1 uses sorted ASCII keys and arrays of scalar values in this schema.
  const body = Buffer.from(JSON.stringify(expected, Object.keys(expected).sort())).toString(
    'base64url'
  );
  const parts = compact.split('.');
  assert.ok(parts.length === 2 && parts[0] === body, 'Qualification mismatch');
  const signature = Buffer.from(parts[1], 'base64url');
  assert.ok(signature.length === 64 && signature.toString('base64url') === parts[1]);
  assert.equal(trust.controller, controller);
  assert.equal(sha256(trust.publicKey), trust.fingerprint);
  const key = createPublicKey({ key: trust.publicKey, format: 'der', type: 'spki' });
  assert.equal(key.asymmetricKeyType, 'ed25519');
  assert.ok(verify(null, Buffer.from(body), key, signature), 'Invalid qualification');
}
