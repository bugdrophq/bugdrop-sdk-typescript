# Protocol v1

The compatibility surface is versioned independently from package versions. The following V1
credential bytes and authentication derivation are normative:

```text
API key: bd_api_v1.<16-byte-base64url-key-id>.<32-byte-base64url-root>
auth secret: HMAC-SHA-256(root, UTF8("bugdrop:auth:v1\0" + keyId))
Authorization: Bearer bd_auth_v1.<keyId>.<base64url-auth-secret>
```

Both API-key segments MUST use canonical unpadded base64url: `keyId` MUST decode to exactly 16 bytes
and `root` MUST decode to exactly 32 bytes. Non-canonical encodings and encoding aliases MUST be
rejected, not normalized. The derived authentication secret MUST also use canonical unpadded
base64url. The complete API key and decoded root never cross the network.

The credential issuer and capability service MUST use the same derivation. At issuance, the service
stores the key ID and `HMAC-SHA-256(server_pepper, auth_secret)` plus non-secret lifecycle metadata;
it MUST NOT store the root/API key, authentication secret, or complete bearer. For a request, the
service parses the canonical `bd_auth_v1` bearer, decodes the authentication secret, applies the
server-pepper HMAC, and compares the result in constant time. Verification against the root/API key
is not a valid V1 implementation because that value never crosses the network.

The compatibility vector is
[`packages/contracts/fixtures/api-key-credential.v1.json`](../packages/contracts/fixtures/api-key-credential.v1.json).
It is a non-production byte-level contract fixture, not a usable credential. Both the SDK and the
authoritative capability service MUST consume this same vector before claiming V1 compatibility.

## Capability exchange request

`POST /v1/submission-capabilities`

The managed production endpoint is
`https://api.bugdrop.dev/v1/submission-capabilities`. Clients may use an explicit override for
staging, loopback development, a customer-controlled proxy, or a supported self-hosted deployment.
They MUST NOT fall back to an current public endpoint after a managed request fails.

Headers:

- `Authorization: Bearer bd_auth_v1.<keyId>.<base64url-auth-secret>`
- `Content-Type: application/json`
- `Accept: application/vnd.bugdrop.submission-capability.v1+json`
- `X-BugDrop-Contract-Version: 1`
- `X-BugDrop-SDK-Version: <installed @bugdrophq/bugdrop package version>`

Body:

```json
{
  "schemaVersion": 1,
  "submissionId": "018f1f2e-7b4a-7c3d-9e10-4f5a6b7c8d90",
  "payloadDigest": "sPybYsPwrJsoR8G8LbuHwYw3y-QHlqrYOfI-8lbJbEQ"
}
```

`submissionId` is an opaque, stable identifier for one logical submission. It is 1-200 valid UTF-8
bytes, is compared exactly without normalization, and MUST NOT contain or be derived from customer
user identity. Retries of the same logical submission use the same ID; a different logical
submission uses a new ID.

`payloadDigest` is the canonical base64url-without-padding encoding of SHA-256 over the exact bytes
of the managed submission request body. It is always 43 characters. It is not a digest of a parsed
object: alternate property order, whitespace, Unicode escaping, line endings, or any other byte
change produces a different binding. Standard base64, padding, aliases, and wrong-length values are
rejected rather than normalized.

The optional `origin` and `environment` fields may narrow a capability. `origin` MUST be one exact,
canonical URL origin: HTTPS in deployed environments, or HTTP only for an explicit loopback host
such as `localhost`, a `.localhost` name, `127.0.0.1`, or `[::1]`. Paths, queries, fragments,
credentials, public HTTP origins, and non-HTTP schemes are rejected. The client rejects
trailing-dot hostnames, default-port aliases, hostname case aliases, and other spellings whose
serialized origin differs from the supplied value. The shared positive and negative vectors are in
[`packages/contracts/fixtures/origin.v1.json`](../packages/contracts/fixtures/origin.v1.json); the
SDK and authoritative capability service MUST consume the same fixture. The client rejects
unexpected caller fields rather than forwarding them. In particular, no Application ID,
repository, installation, labels, flow permissions, or customer user identifiers are accepted by
this operation. Authentication identifies the Application credential only.

Customer applications authenticate, authorize, suspend, and rate-limit their own users before
requesting a capability. BugDrop does not receive an identifier that would let it distinguish those
users. The service may enforce Application-, credential-, network/IP-, replay-, payload-, and
platform-level protections.

The issued capability binds `submissionId` and `payloadDigest`. Managed ingress computes SHA-256
over the received request-body bytes before parsing or delivery and requires both the exact digest
and submission ID to match the capability. A changed byte, alternate JSON serialization, digest
encoding change, or different submission ID fails closed. The normative positive and negative
vectors are in
[`packages/contracts/fixtures/submission-binding.v1.json`](../packages/contracts/fixtures/submission-binding.v1.json).

## Capability exchange response

```json
{
  "schemaVersion": 1,
  "token": "<opaque short-lived capability>",
  "expiresAt": "2026-09-13T20:05:00.000Z"
}
```

The browser treats `token` as opaque, keeps it only in the call stack, rejects an expired response
or a response with more than five minutes remaining outside a 30-second clock-skew allowance, and
passes the token to the hosted widget's
bearer-token provider hook. The hook accepts the submission binding used to request that token. The
browser package does not decode, persist, log, or place the token in a URL.

`expiresAt` MUST use the one canonical UTC representation `YYYY-MM-DDTHH:mm:ss.sssZ`. RFC 3339
offsets, omitted millisecond precision, expanded years, and impossible calendar dates are rejected
rather than normalized.

Fixtures in `packages/contracts/fixtures` are compatibility inputs, not signing examples or usable
credentials. The authoritative service repository must consume the same vector before V1 is claimed
as end-to-end supported.

## Optional widget presentation

The browser loader forwards `presentation` to a compatible managed widget. Both ordinary and
opt-in initialization accept the same serializable presentation object. For example, set
`presentation: { accentColor: '#a1236f' }` to use the same custom accent as the script tag's
`data-color` setting. Omitting `presentation` preserves the existing widget initialization.

The canonical public presentation declaration is `src/widget/managed/presentation-types.ts` in the BugDrop
widget repository. Copy that declaration verbatim to `packages/browser/src/widget-presentation.generated.ts`
when updating the supported options. The paired artifact test compares the two declarations and
exercises the actual packaged SDK and hosted widget. The widget validates and renders the options.

The SDK's required CI job runs the Widget repository's managed browser suite at an immutable
Widget commit with the SDK package built from the current change. The suite loads one
SHA-256-addressed managed widget build through the direct script tag and the packed SDK, then runs
the same expectations for presentation, delivery, and recovery. Widget CI runs that suite against
a pinned SDK commit. Update the counterpart pins in reviewed PRs after qualifying compatible
changes to either repository. The hosted delivery check still verifies the deployed path separately.

The optional presentation bootstrap uses `data-presentation` with a JSON envelope containing
`version: 1` and `options`, bounded to 1024 UTF-16 code units. The widget stages its UI and dispatches
a cancelable `bugdrop:presentation-ready` event on its own script, with the exact envelope as detail.
The SDK acknowledges the matching event from the executing script by preventing its default.
The widget then mounts and emits its usual readiness event. Unsupported widget versions cannot
silently claim readiness for an explicitly requested presentation.

## Stage 0 reconciliation and publication gate

This tranche was cross-checked against the 2026-09-16 decision-complete
`bugdrop-web/docs/account-control-plane-data-layer-proposal.md`, particularly approved decisions
5, 6, 8, and 9 and the Stage 3 SDK publication gate. The SDK contract implements the customer-side
exchange only. It cannot prove managed ingress, receipt consumption, edge revocation, or private
Cloudflare delivery behavior. Those remain service-side conformance requirements, not SDK features.

Before SDK publication, the authoritative Cloudflare implementation MUST consume these versioned
inputs in its own CI against its actual issuer, verifier, ingress, and hosted-widget implementation:

- `api-key-credential.v1.json`: derive the exact bearer from the valid API key; reject every
  `invalidApiKeys` value at the credential parser and every `invalidAuthorizations` value at the
  bearer parser. Store and verify the peppered authentication-secret HMAC, never the API-key root.
- `origin.v1.json`: accept every `valid` origin exactly and reject every `invalid` spelling.
  Also reject a valid origin that is not the Application's configured origin; syntax alone is not
  authorization.
- `submission-binding.v1.json`: accept the exact binding and reject all negative verification
  cases and invalid digest encodings. Hash received bytes before parsing; preserve the submission
  ID exactly. Changing serialization, a body byte, or the ID must prevent delivery.
- `capability-response.v1.json` and `capability-validation.v1.json`: emit the V1 envelope and
  canonical UTC timestamps; exercise the client's five-minute lifetime and 30-second skew boundary
  cases relative to the fixture's `now`. These response checks do not replace signed-token expiry
  verification at ingress. The future-dated fixture is not a live capability.
- `widget-public-api.v1.json`: exercise the hosted controller and binding-aware token-provider hook
  with the browser loader. A failed capability exchange must never invoke anonymous public ingress.

A production-like end-to-end exchange must additionally demonstrate both installed SDK versions in
allowlisted operational evidence; absence of API keys, roots, end-user identities, and stable
reporter pseudonyms from browser inputs and service telemetry; and normalized errors without secret
or payload reflection. The service must prove cross-Application/tenant replay rejection, durable
submission receipt consumption before delivery, expiry and revocation enforcement, and no automatic
retry after ambiguous delivery, as required by the approved control-plane proposal. Local SDK tests
and mocks do not satisfy these service gates. No service deployment or package publication is
included in this tranche.

## Local packed-consumer conformance

The [packed SDK integration harness](integration.md) installs built npm tarballs and uses only public
package exports. Its authoritative-service dependency is the Cloudflare repository's
`managed/local/adapter.mjs`. That local test adapter accepts the existing V1 capability envelope,
submission binding, and exact request-body bytes, and exposes content-free evidence plus local
revocation/failure controls. The adapter is coordinated with the service owner; it does not define
or imply a published managed-submission HTTP route or change the six V1 wire fixtures.

The coordinated managed V1 receipt contract distinguishes token replay from logical submission
reuse: an already-consumed valid token must receive `replay_detected`; a newly minted token for the
same submission ID and payload may return its retained delivered or indeterminate receipt without
another delivery attempt. The local and staging test adapters normalize same-token rejection as
`{ schemaVersion: 1, outcome: "rejected" }`. This is their test envelope, not a public submission
response. These harnesses now require three distinct minted tokens, reject reuse of the original,
and concurrently submit the two replacements. Both replacements must retain the original outcome;
each replacement is then replayed and must be rejected too. All six submissions together must cause
exactly one delivery attempt. This is conformance testing,
not an SDK retry feature or permission to retry an ambiguous GitHub operation.

The independent service run proves local issuer/verifier/receipt interoperability with fake GitHub
delivery. The SDK-only transport fixture and browser controller double do not satisfy that proof or
the real hosted-widget publication gate. The tested service revision and result belong in the
integration PR evidence so that an external implementation change cannot silently redefine the
contract.

## Staging consumer gate dependency

The [staging harness](staging.md) uses the unchanged V1 capability exchange and packed public exports.
Its remote submit/control provider and independent evidence oracle are explicitly external,
coordinated test-only dependencies owned by the Cloudflare and safety tasks. They are not new public
routes or V1 wire fields. No remote provider or approved staging target is currently available, so
missing configuration is a nonzero prerequisite failure, never a skipped/passed remote test. The local
adapter and local observation schema do not establish deployed service or hosted-widget conformance.

The SDK gate also requires the authoritative `test/staging-safety/scenarios.mjs` runner through
a separately hashed compatibility contract. Its private provider adapter uses the installed SDK
for capability issuance while the external provider owns fault injection, retention observations,
and lifecycle completion evidence. Missing or incomplete safety attestations block the combined
gate. These are test-only contracts; they do not add administration APIs to either public package.

The private signed observer consumer follows `bugdrophq/bugdrop`'s
`managed/staging/observation.md` at `eb6300b9be60a8805017ad70c0b0e25c5d10ac2b` (PR 390).
Its schema 2 contract requires fresh UUIDv4 request nonces, exact signed response echoes, v2 HMAC
domains, immutable lease scope, bounded bodies/deadlines, and strict v1 rejection. Independent
synthetic transport fixtures in `test/staging/observer*.mjs` protect those assumptions, including
same-lease replay rejection. `test/staging/drain.test.mjs` protects invocation isolation through
cleanup and expiry. The admission-only remote counter still requires SDK transcript reconciliation;
neither these fixtures nor that counter alone establish complete live staging evidence. Public V1
contracts and the packed safety handshake remain unchanged.

## V2 opt-in contract and implementation status

The [V2 wire contract](contracts/opt-in-v2.md), [state and ownership contract](contracts/opt-in-v2-state.md),
[original authority gates](contracts/opt-in-v2-authority.md) and
[delivery projection contract](contracts/opt-in-v2-outcomes.md),
[token isolation](contracts/opt-in-v2-token.md) and
[approved P0 custody policy](contracts/opt-in-v2-custody.md) record cross-repository
assumptions against the cited runtime `8db5d879dd4ecde0109a9233e4c8cdfdde1412ab` and web
`0c5ce62f85a88c61fa9605d54f7689f435194c04` baselines. Synthetic `opt-in*.v2.json`
fixtures and `test/opt-in-*contract.test.ts` protect canonical vectors, bindings and field order.
The SDK also implements separate `@bugdrophq/bugdrop/server/opt-in` and `@bugdrophq/bugdrop/opt-in`
entrypoints plus a same-origin reference backend and browser transport. Their local tests cover
V2 credential derivation, request binding, pinned confirmation verification, browser package
isolation, bounded transport and coexistence with the classic loader. These tests do not qualify
deployed authentication, original-generation publication, atomic signing, queue/SQL delivery,
hosted widget behavior or account UI. The official mint metric is approved as
durably authorized issuance A, with known signatures and UNKNOWN separate. Durable
accounting qualification and authority/transport prerequisites remain gates. The user
accepted original issuer reservedAt+720h private-state retention, finite replay prevention
and fail-closed ambiguity/storage behavior. P0 is frozen; cross-repository qualification
requirements remain open. The ordinary V1 exports and contracts remain unchanged. The P0
proposal alone does not authorize deployment or package publication.

## Anonymous owner consumer

The anonymous consumer example uses the existing V1 submission binding and capability envelope.
It does not add visitor identity or a new reporting protocol. Its server policy requires exact
origin, same-origin Fetch Metadata and a durable admission callback; its browser transport omits
cookies and does not retry. The managed operator retains responsibility for shared quota and
private destination authorization. See [anonymous installation](anonymous-consumer.md).

## Managed admission V1 extension (prepared, not deployed)

The SDK server option `admission: 'managed-v1'` adds exactly that `admission` field to the
V1 capability request. A supporting service must authenticate and authorize the app, enforce
its capability exchange limit, durably bind the submission ID to the payload and trusted app
context, and recheck revocation before signing. Only then may its V1 response include
`admission: 'managed-v1'`. Unavailable or disabled admission must fail closed.
The ingress must verify the issuer confirmation; echoing the requested value is insufficient.

The SDK requires the exact confirmation for this option and returns only the original V1
capability envelope to the widget. Missing/unknown confirmation is an invalid response with
no retry or fallback. Requests without this option retain their existing behavior. Unknown
request admission versions are rejected. This is an additive V1 extension, not V2 reporting.
`packages/contracts/fixtures/managed-admission.v1.json` is the shared synthetic wire fixture
with the managed runtime contract. Helper and issuer/ingress tests cover downgrade rejection.

The new anonymous helper uses this option so customer servers need only their app API key,
not platform database credentials. This extension neither spends nor resets the delivery
budget and does not provision customer workspace delivery/activity. Those remain operator
configuration. No current deployment or package availability is implied.

## Private hosted fixture backend binding (fixture-backend.v1)

The hosted fixture has an optional self-service backend setup form. With
`SELF_SERVICE_BINDING=1`, the existing private fixture login is still mandatory;
there is no fallback to the deployment's Application or API key. After login,
`POST /backend-binding` accepts exactly `csrf`, `application_id`, and `api_key`
as a bounded same-origin form. This is a fixture server operation, never a
browser SDK configuration field or a new credential-exchange protocol.

The server encrypts the validated binding in an AES-GCM HttpOnly, Secure,
SameSite=Strict cookie, authenticating the exact fixture origin and existing
session ID as associated data. The encryption key is derived with a distinct
versioned domain from the existing private fixture login secret. Bindings expire
in 30 minutes and also require the original live fixture session. The server
renders only the public Application ID. Neither key roots nor decrypted bindings
are saved in fixture Durable Object storage, returned to JavaScript, or logged.
Changing the login secret invalidates encrypted bindings. Managed account key
revocation remains authoritative even while an encrypted fixture cookie exists.

This fixture custody mechanism is not a recommendation to store a production
customer backend's API key in a browser cookie. Real integrations should keep
keys in their backend secret store. Private fixture access does not enroll a
BugDrop user or grant GitHub privileges. Account-side activation and runtime
binding remain separately gated to the approved numeric GitHub canary identity.

## Additive managed adapter contract

The reusable adapter consolidates the SDK v1 backend reference and the explicitly reviewed
Foil `api/bugdrop-capability/v1.ts` plus `lib/bugdrop/{handler,transport,server}.ts` source
at `usefoil/foil-web` commit `becf24d175dbdda28615fed6edf89485418729d7` (2026-11-04). This records a local
source contract, not a claim of deployment or runtime qualification. The corrected overall
server timeout is 18 seconds, allowing a 12-second issuer operation while bounding 18-second
stalls. Tests exercise the real SDK authentication and managed-v1 confirmation with synthetic
credentials and responses; no provider or live report is required.

New adapters default to the trailing-slash `/api/bugdrop-capability/v1/`, managed issuer
`https://managed.bugdrop.dev/v1/submission-capabilities`. Server adapter 0.2.1 omits the optional
environment constraint unless explicitly configured, matching the underlying client. An explicit
constraint must exactly match authoritative scope; null scope requires omission. Deployment
environment names do not select authorization scope.
Existing reference examples retain their own paths and defaults. Native Node raw envelopes
are checked before adapting to the Web interface. Portable interfaces do not imply edge
runtime support: Node20+ and Node crypto are required. See [adapter details](./adapter.md).

Release preparation sets browser/server package metadata to `0.2.0` without changing wire
contracts or the frozen V2 catalog. The new server version is emitted as a raw claim and
normalizes to `null` under that catalog. The frozen observer/safety/receipt contract still
requires `0.1.0`; [local versioned tests](./staging.md#versioned-local-test-coverage) retain a
checksummed real `0.1.0` package and independently exercise the current candidate's rejection.
Neither local fixture selection nor a package version transfers production qualification.

## SDK heartbeat monitoring boundary

The optional [SDK heartbeat](sdk-heartbeat.md) exercises the existing authenticated fixture and
managed V1 submission contract. It reuses reviewed widget GitHub monitoring helpers at
`92dc85d8695d0c0be69af8110081ba9d48b0088a`, but does not reuse the legacy `/api/feedback` browser
runner or its synchronous Issue response. Success requires a validated one-shot managed submission,
a delivered receipt, independent issue verification and scoped cleanup. Private fixture identity
is additive and disabled unless HEARTBEAT_BUILD is configured; ordinary V1 wire contracts and
historical fixture operation are unchanged. The four-field v1 monitoring outcome goes only to
`/api/monitor/sdk-heartbeat` with a distinct secret; it cannot establish script-tag service health.

The managed bootstrap at the pinned widget commit derives `/v1/submissions` from the script URL's
origin. The browser loader supplies no independent submission-endpoint override. Heartbeat target
validation and its endpoint regression test preserve this boundary for both approved managed widget
origins; configuring one origin for the widget and another for submissions must fail before login.

## SDK default widget release qualification

The approved immutable managed asset URL is
`https://widget.bugdrop.dev/widget.managed.<full-lowercase-sha256>.js`.
The Widget team supplies a receipt with `url`, `sha256`, `deployment`, `version` and
`verifiedAt` (canonical UTC with milliseconds). Obtain the approved digest separately
from the receipt. A staging URL, a mutable alias, or a receipt for any other digest
cannot qualify the production pin.

Run `npm run validate` for the offline receipt and script-readback checks. SDK CI runs the
[packed Chromium suite](../test/widget-release/browser.test.mjs) using the Playwright and Chromium
installation from the pinned Widget suite. For hosted qualification, build from the candidate
source, install the SDK's locked Chromium with `npx playwright install chromium`, and run:

```sh
npm run --silent qualify:widget-release -- "$HOST_RECEIPT" "$APPROVED_PIN_SHA256" \
  "$PREVIOUS_BROWSER_TARBALL" "$PREVIOUS_BROWSER_SHA256" "$APPROVED_ALIAS_SHA256"
```

The command installs the candidate tarball and independently verified previous browser tarball
into separate consumers. Both classic and opt-in must open with `widgetUrl` omitted. The candidate
must select the immutable pin, and the previous package must select the old alias. Each script
readback requires a direct HTTP 200 at the exact requested URL and a matching digest over the
decoded bytes. The runner blocks unrelated requests and never submits feedback. A
`widget-release-qualification` JSON receipt records both browser tarball digests, the widget
identities and their MIME/cache headers. For an explicit override check, add
`--preflight-override`. This emits a `widget-override-preflight` receipt with
`candidate.resolution` set to `override`.
Witness the host's immutable caching, JavaScript MIME type, and submission-origin/CORS behavior in
the Widget release evidence.

The browser SDK candidate pins the checksum-addressed Czech-capable managed asset from
[Widget PR #495](https://github.com/bugdrophq/bugdrop/pull/495) in
[the shared loader](../packages/browser/src/loader.ts). Both browser entry points use that
default and the Widget selects the locale from the host page. Qualify the pinned URL with the
approved production receipt before distributing the candidate. Use the exact previous tarball
and its distribution receipt for the legacy default check.

The reported production reference asset on November 29, 2026 was `/widget.managed.v1.js`
with SHA-256 `16a07c2e0c32110bfb2071b4610283ac97db2731785cd5458d934b8bd41d25b6`.
The older SDK default `/widget.v1.js` returned HTTP 403. Successful readback of the old alias
with separately approved bytes remains a release gate.

Run `npm run test:widget-release` to exercise the packed Chromium runner with synthetic assets
served by named localhost subdomains. Set `BUGDROP_PREVIOUS_BROWSER_TARBALL` and
`BUGDROP_PREVIOUS_BROWSER_SHA256` to also test the installed historical SDK. The local
candidate tests intercept the pinned URL and serve synthetic bytes. The hosted readback and
release receipt come from the separate hosted qualification command.

## SDK packaging and Widget parity

The consolidated SDK keeps the versioned fixtures in `packages/contracts/fixtures`. The
0.3.0 package layout leaves V1 and opt-in request fields, binding, response validation, and
the default Widget URL as in 0.2.2. The normal SDK version header and opt-in version metadata
identify the installed version. Existing opt-in catalog normalization applies to versions
outside the configured catalog.

The Widget parity suite pinned by SDK CI at `f530202ec548ef3b7d6f6856b02c4fe317a77677`
reads `packages/browser/package.json`, packs the declared workspace name, and compares the
presentation declaration to the Widget's source before exercising both browser exports.
The SDK release gate also uses the prior public SDK archive and compares both versions
against their checksum-pinned Widget URLs.

### Offline SDK release fixtures

The [packed baseline](../test/widget-release/packed-baseline.test.mjs) exercises the root and
opt-in loaders with no URL override. Both use contract version 1. The candidate checks the
reviewed selection record when present. The historical archive always requires the default
`ade0221c97c51cc1b9cd28584a4b1b5577d9be1c02218b0739b5563f12fb7ab0`. Root can retry a
refused binding. Opt-in sends frozen SDK metadata and spends its one attempt per submission
ID even on refusal. A synthetic script load in JSDOM exercises the controller without
fetching the hosted script or submitting a report.

After `npm run build`, run the fixtures against the local pack or supply the published
`@bugdrophq/bugdrop@0.3.0` tarball for the historical baseline and server file comparison.

```sh
BUGDROP_BASELINE_030_TARBALL=/path/to/bugdrop-0.3.0.tgz \
  node --test test/widget-release/{packed-baseline,manual-selection}.test.mjs
```

The historical archive must have SHA-256
`2dee87066238e4363288403669cd406c67642eacb769b218cdf135de9f395fad`.
The server comparison rebuilds the same sources at both package versions to account for
the embedded version without exempting generated files. Disposable repacks compare every installed file against the starting package. A README-only
change after a transport change still requires delivery review. The maintenance control
starts again from the original package and changes only the README.

The [selection fixture](../test/widget-release/selection-fixture.mjs) models the
[`classic-widget` record from Widget](https://github.com/bugdrophq/bugdrop/blob/8f19ba0e78631acc65b61ff515ef4932c55fd506/scripts/parity/evidence.mjs).
A Widget release leaves the SDK default unchanged. The rehearsal separately checks a manual
SDK request, its current approval, base and previous pin, the canonical release and immutable
host bytes, and the exact proposed edit. Its clock, approval, provenance and readback are
synthetic. A host receipt alone supplies no selection authority. Neither the rehearsal nor
the package binding examples can qualify adoption, hosted delivery or npm publication.

### Explicit rich reports

Only the test suite selects [Widget f530202](https://github.com/bugdrophq/bugdrop/tree/f530202ec548ef3b7d6f6856b02c4fe317a77677).
Run `node scripts/widget-contract.mjs <widget-root>` after building to verify the source
hashes, generated public types and controller methods. The generator uses the managed
receipt and excludes classic Issue results and caller-selected submission IDs.
The [shared browser specification](https://github.com/bugdrophq/bugdrop/blob/f530202ec548ef3b7d6f6856b02c4fe317a77677/scripts/parity/paired.mjs)
runs on both packed entries. CI verifies the release-mode test artifact
`2bf6ccf580772dec48dd7b4f612b1d0e4586baa9057a8884f0df1f7b63480f98`
before using an explicit test URL. This provides no browser SRI or adoption proof.

Both initializers accept `richReports: { sessionProvider }`. Supply the public application
UUID. The synchronous provider returns `null` unless the current principal has consented.
Otherwise return `{ signal, reportConsent: true }` with the same live AbortSignal for that
session. Abort it on revocation, sign-out or principal change. Widget owns policy refresh,
collection and routing. Authorization still takes the V1 binding. The opt-in entry retains
its metadata and one-attempt rule.

An explicit request sets `data-contract-version="2"` and a separate
`data-session-provider`. The initiating script must dispatch the cancelable
`bugdrop:rich-ready` event with detail `rich-v1`. Presentation acknowledgment is independent.
The loader still listens for `bugdrop:ready` and the script load event. Failed loads remove
both providers and the script. The current npm default lacks rich support, so a rich request
against it rejects `ready`. There is no automatic fallback or second embed.

Await `controller.ready` before calling `registerFlow` or `registerVariant`. Both return
Widget handles synchronously. Supply context and initial answers to the handle on each open.
Call `close()` on the opened instance to cancel and await its `result`. A submitted report
returns a delivery receipt. Inline variants also support mount, ready, reset and unmount.
Headless submit returns a receipt. The seven original methods still return promises.

### Isolated candidate fixture

Build with `node scripts/build-candidate-fixture.mjs <archive> <approved-sha256> <new-dir>`.
The client and server resolve from the verified tarball. Keep the output separate from
staging and production. The generated identity records the hashes and both flags start
disabled. On both authenticated HTML and script responses, `X-BugDrop-Candidate` contains
the SDK archive SHA-256. Different fixture builds can share this value. Independently
compare the worker artifact and the successful authenticated `GET /fixture.js` body
with the respective `worker.mjs` and `public/fixture.js` hashes in the approved
`identity.json`. The worker also checks the script against its embedded client hash and
returns 503 without an identity header on mismatch.
Navigation ends consent. A restored page requires a reload and fresh consent.
The candidate entry reuses login, session and CSRF checks. It requires a dedicated
issuer service binding and a separate authority that atomically consumes the exact current
approval before forwarding the request. Approval binds archive digest, application, origin,
Widget and issuer URLs, submission ID, payload digest and expiry. No public issuer fallback,
heartbeat or self-service profile is supported. Only isolated test doubles are configured.

### Isolated rich qualification v1

The private test operator selects this **fixture build** explicitly. The public package,
default Widget, ordinary staging and heartbeat select nothing from it. Run
`node scripts/build-candidate-fixture.mjs <archive> <approved-sha256> <new-dir> --rich-preview-v1 <widget-sha256>`.
Use the full Widget build from [#538](https://github.com/bugdrophq/bugdrop/pull/538),
including both MIT notices. Its SHA-256 is
`0c16842ee3f3f6e3a32222e85ee56b02aad93deea8a43c07e68836bc972bc311`.
This is a separate test input, never a release selection. Verify the SDK archive,
Widget, client and reporter SHA-256 digests separately against independent approval.
Check the serving version and authenticated response bytes before use. The gateway
must verify the same Widget bytes on every load.

Use the generated Worker and client with Worker-first assets, Node compatibility and
a private state namespace dedicated to rich Preview. The namespace can be reused.
The reporter isolates sessions, rate counters and submission bindings by run,
application and deployment. Assign a fresh run ID for every attempt. Switching runs
does not revoke a still-enabled deployment or erase its stored state. Close the
previous authority and disable both gates before starting the next run.
Do not use the ordinary fixture deployment files.
Both enable flags start false. Check closed requests over HTTPS before enabling
anything. Route only the approved window on `https://sdk-rich-fixture.bugdrop.dev`.
The permitted origin for the Widget and issuer is `https://sdk-rich-preview.bugdrop.dev`,
at `/assets/bugdrop/<widget-sha256>/widget.js` and `/v1/submission-capabilities`
respectively. The issuer transport must use the private service binding. Keep both
self-service and heartbeat absent. See the [fixture login requirements](../examples/hosted-fixture/README.md).

The operator provides lowercase UUIDv4 run and application IDs, the reporter version
metadata binding and a fixed positive epoch-millisecond start and end at most twenty
minutes apart. The existing customer handler checks the session, CSRF, rate, lease and
binding. Only this entry requests the staging environment. After these checks a private
authority must enforce both calls against a single independent, immutable approval.

- `readRichV1` receives the exact version-1 [session fields](../examples/hosted-fixture/rich-preview.ts).
  Bind the session to the lowercase SHA-256 of the authenticated session's ASCII CSRF
  value, without retaining the raw value. Require the exact reporter deployment, run,
  SDK archive, client, endpoints, application, window and staging environment. Return
  those fields plus only the approved submission ID and payload digest, or deny.
- `consumeRichV1` accepts that exact record. Verify continued authority and the armed
  approval, atomically consume once and return true only to the successful caller.
  Preserve consumption after timeouts, lost replies and cancellation. Close independently
  at expiry or earlier on failure. Neither RPC may be exposed to the browser.

The root provider rejects its first callback locally. Observe only the frozen submission
ID and payload digest. The Widget reads the matching held or armed root authorization
from the same consent signal. Verify the synthetic report and seal out of band, dismiss
the paused dialog, explicitly allow once, reopen and choose Try Again within ten seconds.
The hold does not extend an earlier Widget deadline. Changed bindings, navigation and
expiry end the hold. Spending precedes any authorization request. Never synthesize a
second report or retry an uncertain exchange. Reconcile the independent records, close
the authority, disable both gates and verify closure. This repository neither operates
that authority nor treats a closed probe as evidence of actual delivery.
