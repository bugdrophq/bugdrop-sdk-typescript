# BugDrop TypeScript SDK

Official TypeScript packages for adding authenticated BugDrop feedback to an application. The SDK
is an additional installation method; BugDrop's direct script-tag installation remains supported.

- `@bugdrophq/bugdrop` loads and controls the hosted BugDrop widget.
- `@bugdrophq/bugdrop-server` exchanges a server-only Application credential for a short-lived submission
  capability after your application applies its own access controls.

The SDK is in preview for approved integrations. The
[private V1 beta bundle](docs/beta-consumer.md) provides pinned tarballs for invited testers.
Confirm hosted delivery readiness for the specific Application with your beta operator.
Earlier private tarballs used `@bugdrop/browser` and `@bugdrop/server`. When upgrading those
installations, update the two package names in both dependencies and imports.

## Security model

The Application ID is public. `BUGDROP_API_KEY` belongs only in backend code. BugDrop authenticates
the Application represented by that credential; it does not authenticate, identify, suspend, or
track the people using the customer application. Your token endpoint must apply your application's
own authentication, authorization, suspension, abuse-prevention, and user-specific rate limits,
along with its usual same-origin and CSRF protections, before calling BugDrop.

Use the [V1 customer backend reference](examples/v1-backend/README.md) for a bounded same-origin
route, a required customer access/CSRF policy, and a browser token provider. The example's local
fixture tests do not establish deployed service or hosted widget readiness.

Do not accept repository, installation, labels, flow permissions, or origin overrides from the
browser. Those values are resolved from the Application on BugDrop's servers.

The packages default to BugDrop's versioned managed endpoints at `api.bugdrop.dev` and
`widget.bugdrop.dev`. Endpoint overrides exist only for explicit staging, local development,
customer proxies, and future self-hosting; the SDK never falls back to the current public service.

The SDK derives an Application authentication bearer from the API key and never sends the complete
key or its root secret to BugDrop. The capability request contains no customer user identifier.
BugDrop may enforce protections at the Application, credential, network/IP, replay, payload, and
platform levels, but user-specific enforcement remains entirely with the customer application. Each
capability is bound to a per-submission ID and the SHA-256 digest of the exact submission request
bytes; neither value may identify or be derived from a customer user.

Direct script-tag installation remains supported as a first-class alternative to the SDK. Its
authenticated provider returns only the opaque token string to the widget; see the
[architecture](docs/architecture.md#direct-script-tag-installation) for the complete boundary.

The current simple system remains supported. Migration is optional and manual: account creation
and SDK imports do not automatically claim or enroll existing integrations or backfill their
identity or telemetry. To migrate a page, deliberately configure its Application and backend token
endpoint, replace its old widget script, and reload. Do not run both installations on that page;
other existing integrations can continue unchanged. See the linked manual migration guidance.

## Development

Repository development requires Node.js 20.19 or newer. The published server package targets
Node.js 20 or newer.

```sh
npm ci
npm run validate
```

Local commands do not publish packages. The [SDK release workflow](docs/npm-release.md) requires
explicit approval before npm Trusted Publishing can run. See [architecture](docs/architecture.md),
[protocol](docs/protocol.md), [security contract](docs/security.md), and the
[Next.js](docs/examples/nextjs-route.md) and [Express](docs/examples/express-route.md) endpoint
examples for details.

## Private V1 beta bundle

Use the [portable consumer guide](docs/beta-consumer.md) to produce a commit-identified bundle of
both packed packages, a relative-path lockfile, and TypeScript browser/server entrypoints using
the existing V1 helpers. `npm run beta:bundle` requires clean committed source and performs no
publication or deployment. Hosted fresh-user acceptance remains a separate operator-owned gate.

## Managed capability adapters

Use `createCapabilityHandler` from `@bugdrophq/bugdrop-server/adapter` for a Node20+ Web
Request/Response handler or `createNodeCapabilityHandler` from `@bugdrophq/bugdrop-server/node`
for native Node streams. Select explicit anonymous or customer-policy mode and enable
with literal `true`. Both default to `/api/bugdrop-capability/v1/` and managed production
admission. The browser exports `createAnonymousTokenProvider` and
`createCustomerPolicyTokenProvider` (requires a customer CSRF source).
See [adapter usage and security limits](https://github.com/bugdrophq/bugdrop-sdk-typescript/blob/main/docs/adapter.md).

The [0.2.0 release preparation](docs/releases/0.2.0.md) describes the private adapter
candidate and remaining publication and hosted-qualification gates.
