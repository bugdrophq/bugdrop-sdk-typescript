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

## Selection and publication holds

Ordinary publication is paused pending unified Widget adoption. The shipped default stays
at the verified 0.3.0 digest. A Widget release cannot change it. The manual
`select-widget.yml` workflow runs on SDK main and defaults to read-only verification of
the released version, exact digest, previous pin and SDK base. It checks the immutable host,
release assets, deployment attestation and canonical source ancestry. A separately built
legacy asset cannot qualify. Both selection and packed qualification require the immutable
host's JavaScript MIME type and its three cache directives in any order (`public`,
`immutable` and a positive `max-age`).

Only a separately approved request may produce a patch for review. The protected host
readback must occur within the active approval window. The patch files are the loader
and the dispatch audit record. A version change belongs in a separate reviewed change before
selection. CI compares the exact diff to the approved request. A rollback needs fresh
approval and an eligible retained artifact. No selection job can push, merge or publish.

Publication checks both packed defaults, the cumulative source and archive differences from
the verified public release, the reviewed tree on adoption and a separate approval for the
exact package. An unexplained or mixed change requires delivery evidence. Only positively
identified integration changes with the same pin can avoid that proof. A README change
with the required version bump must reproduce both packed inventories apart from the
README. Preparation rebuilds the same clean source at each version. The gate checks that
only the browser workspace version fields changed in the manifest and lockfile, and that
no other source or dependency changed since the verified release. The first unified SDK
requires selection. Delivery and adoption require the matching signed
[Widget v1 record](https://github.com/bugdrophq/bugdrop/blob/f530202ec548ef3b7d6f6856b02c4fe317a77677/scripts/parity/evidence.mjs)
as compact dispatch input. A local comparison or a rehearsal cannot authorize publication.

The protected approval and verification adapter is intentionally unprovisioned. Patch
generation, pin changes and publication fail closed until it is separately established.
No workflow input can configure trust. An urgent old-pin fix would require a separate
maintenance decision, restoration of the verified public product baseline and renewed review.
