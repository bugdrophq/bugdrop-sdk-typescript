# TypeScript SDK releases

Both `@bugdrophq/bugdrop` and `@bugdrophq/bugdrop-server` release together. Bump the two
workspace versions and lockfile in a reviewed PR. Leave the private contracts workspace on its
own version.

## Verify and publish

1. In [SDK npm release](https://github.com/bugdrophq/bugdrop-sdk-typescript/actions/workflows/npm-release.yml),
   choose **Run workflow** on `main`. Supply the intended SDK version, the previous public
   SDK version, and the approved managed Widget SHA-256 from the hosting release receipt.
   Supply the previous Widget SHA-256 as well if the pin changed. Keep the hosting receipt
   with the release review.
2. Leave `publish` off to rehearse. The workflow runs the same checks as merge CI, builds and
   installs the portable archives, and loads the candidate and previous public Browser SDKs
   against their live checksum-pinned Widget URLs. It records the checksums and hosted browser
   results in the workflow artifacts. The dry run can use the already-published SDK version
   and does not require npm credentials.
3. For an approved release, dispatch with `publish` on. After the checks succeed, the
   `npm-release` environment pauses the job. Review the source commit, Widget pin, and SHA-256
   values in the run summary, then use **Review deployments** to approve the exact run.
   For changes to submission or delivery, verify the separate staging dogfood or rehearsal
   receipt before approving. The npm workflow exercises the local staging tests and live Widget
   loading. Staging report submissions still use the separately approved staging environment.
4. GitHub Actions uses npm Trusted Publishing to upload the verified archives. The workflow
   checks both public `latest` tags and verifies an unauthenticated install in ESM and CommonJS
   before it publishes the GitHub Release at the tested commit.

If a run failed after one npm package went live, rerun it from the same commit. The publisher
accepts an already-published version only if it is `latest` and the downloaded bytes match the
tested archive. It checks both packages before it submits any missing version. An unexpected
latest version, a conflicting archive, or a GitHub tag on a different commit requires investigation.

## Trusted Publishing setup

The GitHub environment is `npm-release`. Restrict it to the `main` branch, require a release
reviewer, and disable bypassing environment protection rules. The release workflow uses
`id-token: write` only in the protected publishing job.

On each npm package, grant **Allow npm publish** to the GitHub Actions trusted publisher with
organization `bugdrophq`, repository `bugdrop-sdk-typescript`, workflow `npm-release.yml`, and
environment `npm-release`. Dist-tag management permission and an npm token are unnecessary.
Create the bindings when an approved release is ready. npm expires a new binding that does
not complete its first successful publish within two days.

[npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)
