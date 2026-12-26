import worker from './worker.js';
import type { FixtureEnv, FixtureExecutionContext } from './types.js';
export { FixtureState } from './state.js';

declare const ARCHIVE_SHA256: string;
declare const CLIENT_SHA256: string;
export interface Approval {
  archiveDigest: string;
  applicationId: string;
  origin: string;
  widgetUrl: string;
  issuer: string;
  submissionId: string;
  payloadDigest: string;
  expires: number;
}
interface CandidateEnv extends FixtureEnv {
  CANDIDATE_ENABLED?: string;
  CANDIDATE_APPROVAL?: Approval | (() => Promise<Approval>);
  // A separate trusted authority must atomically consume the exact, still-live grant.
  CANDIDATE_AUTHORITY?: { consume(approval: Approval): Promise<boolean> };
}

export default {
  async fetch(request: Request, env: CandidateEnv, context?: FixtureExecutionContext) {
    const unavailable = () =>
      new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    const service = env.CAPABILITY_SERVICE;
    if (
      env.FIXTURE_ENABLED !== 'true' ||
      env.HEARTBEAT_BUILD !== undefined ||
      env.SELF_SERVICE_BINDING !== undefined ||
      !service
    )
      return unavailable();
    const url = new URL(request.url);
    if (
      url.origin !== env.FIXTURE_ORIGIN ||
      url.search ||
      url.hash ||
      url.pathname === '/backend-binding'
    )
      return unavailable();
    // Login and CSRF checks remain in the existing fixture. No public issuer fallback.
    const guarded = {
      ...env,
      CAPABILITY_SERVICE: {
        async fetch(outbound: Request) {
          if (outbound.signal.aborted || env.CANDIDATE_ENABLED !== 'true') return unavailable();
          const source = env.CANDIDATE_APPROVAL;
          const grant = typeof source === 'function' ? await source() : source;
          const now = Date.now();
          if (
            outbound.signal.aborted ||
            !grant ||
            !Number.isSafeInteger(grant.expires) ||
            grant.expires <= now ||
            grant.expires > now + 1200000 ||
            grant.archiveDigest !== ARCHIVE_SHA256 ||
            grant.applicationId !== env.APPLICATION_ID ||
            grant.origin !== env.FIXTURE_ORIGIN ||
            grant.widgetUrl !== env.WIDGET_URL ||
            grant.issuer !== env.BUGDROP_CAPABILITY_ENDPOINT ||
            outbound.url !== grant.issuer
          )
            return unavailable();
          const { submissionId, payloadDigest } = await outbound.clone().json();
          if (
            submissionId !== grant.submissionId ||
            payloadDigest !== grant.payloadDigest ||
            (await env.CANDIDATE_AUTHORITY?.consume({ ...grant })) !== true ||
            grant.expires <= Date.now() ||
            outbound.signal.aborted
          )
            return unavailable();
          return service.fetch(outbound);
        },
      },
    };
    const response = await worker.fetch(request, guarded, context);
    if (response.ok && url.pathname === '/fixture.js') {
      const digest = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer());
      const hash = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, '0')
      ).join('');
      if (hash !== CLIENT_SHA256) return unavailable();
    }
    if (response.ok) response.headers.set('X-BugDrop-Candidate', ARCHIVE_SHA256);
    return response;
  },
};
