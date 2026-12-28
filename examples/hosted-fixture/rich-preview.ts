import candidate, { type Approval } from './candidate.js';
import { richStaging } from './capability.js';
import type { FixtureEnv, FixtureExecutionContext } from './types.js';
export { FixtureState } from './state.js';

declare const ARCHIVE_SHA256: string;
declare const CLIENT_SHA256: string;
declare const WIDGET_SHA256: string;
const origin = 'https://sdk-rich-fixture.bugdrop.dev';
const gateway = 'https://sdk-rich-preview.bugdrop.dev';
const issuer = gateway + '/v1/submission-capabilities';
const widgetUrl = gateway + '/assets/bugdrop/' + WIDGET_SHA256 + '/widget.js';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
interface Scope {
  version: 1;
  runId: string;
  deploymentId: string;
  startsAt: number;
  expires: number;
  archiveDigest: string;
  clientDigest: string;
  applicationId: string;
  origin: string;
  widgetUrl: string;
  issuer: string;
  environment: 'staging';
}
interface Session extends Scope {
  sessionDigest: string;
}
interface Control {
  readRichV1(scope: Session): Promise<unknown>;
  consumeRichV1(seal: Session & Approval): Promise<boolean>;
}
interface Env extends FixtureEnv {
  CANDIDATE_ENABLED?: string;
  RUN_ID: string;
  START_MS: string;
  END_MS: string;
  REPORTER_VERSION: { id: string };
  RICH_AUTHORITY: Control;
}

function active(scope: Scope) {
  const now = Date.now();
  return (
    Number.isSafeInteger(scope.startsAt) &&
    Number.isSafeInteger(scope.expires) &&
    scope.startsAt > 0 &&
    scope.startsAt <= now &&
    now < scope.expires &&
    scope.expires - scope.startsAt <= 1200000
  );
}
function scopeFor(env: Env): Scope {
  const scope: Scope = {
    version: 1,
    runId: env.RUN_ID,
    deploymentId: env.REPORTER_VERSION.id,
    startsAt: Number(env.START_MS),
    expires: Number(env.END_MS),
    archiveDigest: ARCHIVE_SHA256,
    clientDigest: CLIENT_SHA256,
    applicationId: env.APPLICATION_ID,
    origin,
    widgetUrl,
    issuer,
    environment: 'staging',
  };
  if (
    !active(scope) ||
    ![scope.runId, scope.applicationId, scope.deploymentId].every(
      (id) => typeof id === 'string' && uuid.test(id)
    ) ||
    env.FIXTURE_ORIGIN !== origin ||
    env.WIDGET_URL !== widgetUrl ||
    env.BUGDROP_CAPABILITY_ENDPOINT !== issuer ||
    typeof env.RICH_AUTHORITY?.readRichV1 !== 'function' ||
    typeof env.RICH_AUTHORITY.consumeRichV1 !== 'function' ||
    typeof env.CAPABILITY_SERVICE?.fetch !== 'function' ||
    'CANDIDATE_APPROVAL' in env ||
    'CANDIDATE_AUTHORITY' in env
  )
    throw Error('Unavailable');
  return Object.freeze(scope);
}

async function approved(session: Session, control: Control): Promise<Approval> {
  const result = await control.readRichV1({ ...session });
  if (!active(session) || !result || typeof result !== 'object' || Array.isArray(result))
    throw Error('Unavailable');
  const obj = result as Record<string, unknown>;
  if (
    Object.keys(obj).length !== Object.keys(session).length + 2 ||
    !Object.entries(session).every(
      ([key, value]) => Object.hasOwn(obj, key) && obj[key] === value
    ) ||
    typeof obj.submissionId !== 'string' ||
    !uuid.test(obj.submissionId) ||
    typeof obj.payloadDigest !== 'string' ||
    !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(obj.payloadDigest)
  )
    throw Error('Unavailable');
  return Object.freeze({
    ...session,
    submissionId: obj.submissionId,
    payloadDigest: obj.payloadDigest,
  });
}

// The existing policy validates the authenticated session and CSRF before either RPC.
function guarded(request: Request, env: Env, scope: Scope) {
  const control = env.RICH_AUTHORITY;
  const service = env.CAPABILITY_SERVICE;
  const state = env.FIXTURE_STATE;
  const prefix = `rich-v1:${scope.runId}:${scope.applicationId}:${scope.deploymentId}`;
  function live() {
    return active(scope) && !request.signal.aborted;
  }
  return {
    ...env,
    [richStaging]: true as const,
    // Keep the shared fixture's sessions and submission leases inside this run.
    FIXTURE_STATE: {
      idFromName: (name: string) => state.idFromName(`${prefix}:${name}`),
      get: (id: unknown) => state.get(id),
    },
    async CANDIDATE_APPROVAL() {
      const csrf = request.headers.get('X-BugDrop-CSRF-Token');
      if (!csrf || !live()) throw Error('Unavailable');
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(csrf));
      const sessionDigest = Array.from(new Uint8Array(bytes), (b) =>
        b.toString(16).padStart(2, '0')
      ).join('');
      return approved({ ...scope, sessionDigest }, control);
    },
    CANDIDATE_AUTHORITY: {
      async consume(grant: Approval) {
        return (
          live() && (await control.consumeRichV1(grant as Session & Approval)) === true && live()
        );
      },
    },
    CAPABILITY_SERVICE: {
      async fetch(outbound: Request) {
        if (
          !live() ||
          !service ||
          outbound.signal.aborted ||
          outbound.method !== 'POST' ||
          outbound.url !== issuer
        )
          throw Error('Unavailable');
        return service.fetch(outbound);
      },
    },
  };
}
const closed = () => new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
export default {
  async fetch(request: Request, env: Env, context?: FixtureExecutionContext) {
    try {
      if (
        env.FIXTURE_ENABLED !== 'true' ||
        env.CANDIDATE_ENABLED !== 'true' ||
        request.signal.aborted
      )
        return closed();
      const scope = scopeFor(env);
      const response = await candidate.fetch(request, guarded(request, env, scope), context);
      if (!active(scope) || request.signal.aborted) return closed();
      if (response.ok) response.headers.set('X-BugDrop-Widget', WIDGET_SHA256);
      if (response.ok && new URL(request.url).pathname === '/') {
        const html = (await response.text()).replace(
          'id="open"',
          'id="open" data-until="' + String(scope.expires) + '"'
        );
        const headers = new Headers(response.headers);
        headers.delete('Content-Length');
        headers.set(
          'Content-Security-Policy',
          "default-src 'none'; script-src 'self' " +
            gateway +
            "; connect-src 'self' " +
            gateway +
            "; style-src 'unsafe-inline'; img-src 'self' blob: data:; form-action 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'"
        );
        return new Response(
          html.replace(
            '<meta charset="utf-8">',
            '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
          ),
          { headers }
        );
      }
      return response;
    } catch {
      return closed();
    }
  },
};
