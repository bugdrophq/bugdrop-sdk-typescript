export const stableWidgetAlias = 'https://widget.bugdrop.dev/widget.v1.js';

export function requireSha256(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
    throw new Error('Expected a full lowercase SHA-256');
  }
  return value;
}

export function validateWidgetReleaseReceipt(receipt, approvedSha256) {
  const sha256 = requireSha256(approvedSha256);
  const url = `https://widget.bugdrop.dev/widget.managed.${sha256}.js`;
  if (receipt?.url !== url || receipt.sha256 !== sha256) {
    throw new Error('Widget release receipt does not match the approved URL and SHA-256');
  }
  const { deployment, version, verifiedAt } = receipt;
  if (
    ![deployment, version].every(
      (value) => typeof value === 'string' && value.trim() === value && value
    )
  ) {
    throw new Error('Widget release receipt requires deployment and version identifiers');
  }
  if (
    typeof verifiedAt !== 'string' ||
    !Number.isFinite(Date.parse(verifiedAt)) ||
    new Date(verifiedAt).toISOString() !== verifiedAt
  ) {
    throw new Error('Widget release receipt requires a canonical UTC verification timestamp');
  }
  return { url, sha256, deployment, version, verifiedAt };
}
