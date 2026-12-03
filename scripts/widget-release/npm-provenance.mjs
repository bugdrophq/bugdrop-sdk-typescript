import assert from 'node:assert/strict';

export const provenanceType = 'https://slsa.dev/provenance/v1';

export function verifyProvenance(audit, { name, version, digest, repository, commit, runId }) {
  assert.deepEqual(audit.invalid, []);
  assert.deepEqual(audit.missing, []);
  const verified = audit.verified.find((pack) => pack.name === name && pack.version === version);
  const attestations = verified?.attestationBundles.filter(
    (b) => b.predicateType === provenanceType
  );
  assert.equal(attestations?.length, 1, 'Expected one verified SLSA provenance attestation');
  const statement = JSON.parse(
    Buffer.from(attestations[0].bundle.dsseEnvelope.payload, 'base64').toString('utf8')
  );
  assert.equal(statement.predicateType, provenanceType);
  const packagePath = name.split('/').map(encodeURIComponent).join('/');
  assert.deepEqual(statement.subject, [
    { name: `pkg:npm/${packagePath}@${version}`, digest: { sha512: digest } },
  ]);
  const { buildDefinition, runDetails } = statement.predicate;
  const source = `https://github.com/${repository}`;
  const ref = 'refs/heads/main';
  assert.equal(
    buildDefinition.buildType,
    'https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1'
  );
  assert.deepEqual(buildDefinition.externalParameters.workflow, {
    repository: source,
    path: '.github/workflows/npm-release.yml',
    ref,
  });
  assert.equal(buildDefinition.internalParameters.github.event_name, 'workflow_dispatch');
  assert.ok(
    buildDefinition.resolvedDependencies.some(
      (dependency) =>
        dependency.uri === `git+${source}@${ref}` && dependency.digest.gitCommit === commit
    ),
    'Provenance source commit differs'
  );
  const invocation = new URL(runDetails.metadata.invocationId);
  assert.equal(invocation.origin, 'https://github.com');
  const attemptPrefix = `/${repository}/actions/runs/${runId}/attempts/`;
  assert.ok(invocation.pathname.startsWith(attemptPrefix));
  assert.match(invocation.pathname.slice(attemptPrefix.length), /^[1-9][0-9]*$/);
}
