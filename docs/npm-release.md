# TypeScript SDK releases

Bump the `@bugdrophq/bugdrop` workspace version and lockfile in a reviewed PR. The private
contracts workspace uses its own version.

## Verify and publish

1. In [SDK npm release](https://github.com/bugdrophq/bugdrop-sdk-typescript/actions/workflows/npm-release.yml),
   choose **Run workflow** on `main`. Supply the intended SDK version, previous public
   SDK version, and the approved managed Widget SHA-256. Supply the previous Widget SHA-256
   if the pin changed.
2. Leave `publish` off to rehearse. The workflow runs merge CI, tests the exact release
   archive, and loads the candidate and previous public SDK against their checksum-pinned
   hosted Widget URLs. It records one archive, its SHA-256, and the hosted qualification
   receipt. Staging submissions have a separate workflow and approval.
3. For an approved release, dispatch with `publish` on. The check before publication
   requires the expected previous `latest` and an unused target version. Review the
   commit, Widget pin, and archive SHA-256 at the existing `npm-release` approval gate.
4. The protected job publishes the verified archive with npm Trusted Publishing. The
   verification job waits up to 20 minutes for registry metadata, tarball, and provenance
   to converge. It verifies matching SHA-256 and integrity, an anonymous exact-version
   install, signatures and provenance for the release workflow and commit, and all six
   ESM and CommonJS entries including the browser guards. The GitHub Release records the
   verified commit, SDK archive, checksums, and qualification receipt.

If npm accepted the upload but verification did not converge, reconcile the registry's
version, bytes, `latest`, and provenance first. Request approval for a verification-only
retry of the same run with the successful publish job retained. A retry capable of
publishing requires its own approval. Stop on conflicting bytes, tag, version, or source.

## Trusted Publishing

The `npm-release` GitHub environment restricts release approval to `main`. Only the protected
publish job requests `id-token: write`. The active npm Trusted Publishing grant for
`@bugdrophq/bugdrop` names organization `bugdrophq`, repository `bugdrop-sdk-typescript`,
workflow `npm-release.yml`, and environment `npm-release`.

[npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) ·
[Verifying npm provenance](https://docs.npmjs.com/viewing-package-provenance/)
