# BugDrop TypeScript SDK

The official TypeScript SDK for adding authenticated BugDrop feedback to an application. The SDK
is an additional installation method; BugDrop's direct script-tag installation remains supported.

- `@bugdrophq/bugdrop` loads and controls the hosted BugDrop widget.
- `@bugdrophq/bugdrop/server` exchanges a server-only Application credential for a short-lived submission
  capability after your application applies its own access controls.

The SDK is in preview for approved integrations. The
[private V1 beta bundle](docs/beta-consumer.md) provides a pinned archive for invited testers.
Confirm hosted delivery readiness for the specific Application with your beta operator.
Use the [SDK migration guide](docs/migrate-0.3.0.md) to update dependencies and imports from earlier releases.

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

The SDK defaults to BugDrop's versioned managed endpoints at `api.bugdrop.dev` and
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

Repository development requires Node.js 20.19 or newer. The published server entries target
Node.js 20 or newer.

```sh
npm ci
npm run validate
```

In a fresh clone, `npm ci` sets the repository's Git hook path to `.githooks`.
Run `npm run prepare` to retry setup after installing with scripts disabled.
Check the active path with `git config --show-origin --get core.hooksPath`.

- Before commit, `npm run lint:staged` applies ESLint fixes and Prettier to staged
  JavaScript and TypeScript, and formats staged data, markup and documentation.
  Review any fixes and restage manual corrections if a check fails.
- Before push, `npm run typecheck`, `npm test` and `npm run knip:all` check your
  working tree. Run `npm run knip` or `npm run knip:production` to isolate a failure.
  CI checks the pushed revision independently.

Setup skips CI, missing Git, existing hooks, custom hook paths and repositories
with linked worktrees. Local Git settings are shared across worktrees. To keep your
existing setup, call `sh .githooks/pre-commit` and `sh .githooks/pre-push` from
the corresponding hooks in SDK checkouts and propagate failures. To undo automatic
setup, run `git config --local --unset core.hooksPath` only if this installer set it.

### Hook status

Run `npm run hooks:status` in the current checkout or `npm run hooks:status -- --all`
to include every registered worktree. The report shows the branch or detached
state, commit, checkout path and effective hook path and scope. Keep this output
local. It can contain private paths.

- `enabled` means Git points to the SDK hooks and their prerequisites are present.
- `ready` means the checkout has the hooks and tools with worktree config enabled.
- `needs-update` or `broken` identifies missing or changed prerequisites. Check the
  branch and dependency versions before installing or changing anything.
- `user-managed` and `skipped` identify custom hooks or an ineligible checkout.

This command reads Git metadata, hook files and package information. It does
not execute hooks, install tools or modify configuration.

### Opt in to hooks in one worktree

In a trusted, branch-based checkout with dependencies installed, check
`git config --local --bool --get extensions.worktreeConfig`. If it is already
`true` and status reports `ready`, run these commands from the selected worktree.

```sh
npm run hooks:enable -- --dry-run
npm run hooks:enable
npm run hooks:status
```

The command adds a conditional include to that checkout's Git metadata.
It matches the exact Git directory so a new sibling that copies the setting
does not activate the hooks. The shared repository config stays unchanged.
If worktree configuration is disabled, consult the repository owner before
changing it. The commands never turn it on. Existing custom paths, including
shared settings from single-clone setup, remain under your control.

Use `npm run hooks:disable` to remove only this opt-in. Disable before moving
the repository or switching to a branch without this tooling. Git settings
follow the worktree across branch switches, while `.githooks` comes from
the checked-out branch. Recheck status after switching or moving.

If setup reports a conflict, inspect `git config --show-origin --show-scope
--get-all core.hooksPath` and `git rev-parse --absolute-git-dir`. Inspect
`config.worktree` and `bugdrop-hooks.config` in that directory for a changed
include or a stale path. Preserve custom edits. Restore the original managed
settings before retrying disable, or integrate the hooks manually as above.

### Dependency audits

`npm run audit` checks the root workspace and `examples/hosted-fixture` from
their lockfiles, including development dependencies. It runs inside
`npm run check` and `npm run validate` and needs a Git checkout and registry
access. No separate fixture install is required. Low findings are reported.
Moderate or higher findings and incomplete audits fail the check.

When adding an independent npm project, commit its manifest and lockfile,
register its repository-relative lockfile path in `scripts/audit-lockfiles.mjs`,
and extend the test inventory in `test/audit-lockfiles.test.ts`. Each project
must use a single version 2 or 3 package lock or shrinkwrap. Run `npm audit` in the affected
directory to inspect findings.

Local commands do not publish packages. The [SDK release workflow](docs/npm-release.md) requires
explicit approval before npm Trusted Publishing can run. See [architecture](docs/architecture.md),
[protocol](docs/protocol.md), [security contract](docs/security.md), and the
[Next.js](docs/examples/nextjs-route.md) and [Express](docs/examples/express-route.md) endpoint
examples for details.

## Private V1 beta bundle

Use the [portable consumer guide](docs/beta-consumer.md) to produce a commit-identified bundle with
one SDK archive, a relative-path lockfile, and TypeScript browser/server entry points using
the existing V1 helpers. `npm run beta:bundle` requires clean committed source and performs no
publication or deployment. Hosted fresh-user acceptance remains a separate operator-owned gate.

## Managed capability adapters

Use `createCapabilityHandler` from `@bugdrophq/bugdrop/server/adapter` for a Node20+ Web
Request/Response handler or `createNodeCapabilityHandler` from `@bugdrophq/bugdrop/server/node`
for native Node streams. Select explicit anonymous or customer-policy mode and enable
with literal `true`. Both default to `/api/bugdrop-capability/v1/` and managed production
admission. The browser exports `createAnonymousTokenProvider` and
`createCustomerPolicyTokenProvider` (requires a customer CSRF source).
See [adapter usage and security limits](https://github.com/bugdrophq/bugdrop-sdk-typescript/blob/main/docs/adapter.md).

The [0.2.0 release preparation](docs/releases/0.2.0.md) describes the private adapter
candidate and remaining publication and hosted-qualification gates.
