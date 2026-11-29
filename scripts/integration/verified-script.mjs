import { createHash } from 'node:crypto';

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function readVerifiedScript(route, asset) {
  const request = route.request();
  if (request.method() !== 'GET' || request.url() !== asset.url) {
    throw new Error('Unexpected widget script request');
  }
  const response = await route.fetch({ maxRedirects: 0 });
  if (response.status() !== 200 || response.url() !== asset.url) {
    throw new Error('Script response must be HTTP 200 from the exact requested URL');
  }
  if (sha256(await response.body()) !== asset.sha256) {
    throw new Error('Script SHA-256 mismatch');
  }
  return response;
}
