import {
  BugDrop,
  createCustomerPolicyTokenProvider,
  type SubmissionTokenProvider,
} from '@bugdrophq/bugdrop';

declare const WIDGET_SHA256: string;
const button = document.querySelector<HTMLButtonElement>('#open');
const status = document.querySelector<HTMLElement>('#status');
if (!button || !status) throw Error('Missing fixture launcher');
const { application, widget, csrf, until } = button.dataset;
const expires = Number(until);
delete button.dataset.csrf;
if (
  !application ||
  !csrf ||
  !Number.isSafeInteger(expires) ||
  expires <= Date.now() ||
  widget !== 'https://sdk-rich-preview.bugdrop.dev/assets/bugdrop/' + WIDGET_SHA256 + '/widget.js'
)
  throw Error('Invalid qualification settings');
const session = new AbortController();
const { signal } = session;
const authorize = createCustomerPolicyTokenProvider(() => csrf, {
  path: '/api/bugdrop-capability/v1',
  signal,
});
const arm = document.createElement('button');
arm.textContent = 'Allow one authorization attempt';
arm.disabled = true;
status.after(arm);
const display = document.createElement('output');
display.style.overflowWrap = 'anywhere';
status.before(display);
type Binding = Readonly<Parameters<SubmissionTokenProvider>[0]>;
let frozen: Binding | undefined;
let phase: 'waiting' | 'held' | 'armed' | 'spent' | 'blocked' = 'waiting';
let heldAt = 0;
let holdTimer: ReturnType<typeof setTimeout> | undefined;
let consent = false;
const end = () => {
  clearTimeout(holdTimer);
  clearTimeout(expiryTimer);
  phase = 'blocked';
  frozen = undefined;
  session.abort();
  display.textContent = '';
  status.textContent = 'Authorization: blocked.';
  arm.disabled = button.disabled = true;
};
const expiryTimer = setTimeout(end, expires - Date.now());
window.addEventListener('pagehide', end, { once: true });
function live() {
  const now = Date.now();
  if (
    now >= expires ||
    ((phase === 'held' || phase === 'armed') && (now < heldAt || now - heldAt >= 10000))
  )
    end();
  return consent && !signal.aborted;
}
function sessionProvider() {
  if (!live()) return null;
  const rootAuthorization =
    frozen && (phase === 'held' || phase === 'armed') ? { phase, ...frozen } : undefined;
  return {
    signal,
    reportConsent: true as const,
    ...(rootAuthorization ? { rootAuthorization } : {}),
  };
}
function deny(): never {
  throw Error('Unable to authorize');
}
const tokenProvider: SubmissionTokenProvider = (input) => {
  if (!live() || phase === 'spent') return deny();
  if (phase === 'waiting') {
    if (
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        input.submissionId
      )
    ) {
      end();
      return deny();
    }
    frozen = Object.freeze({
      submissionId: input.submissionId,
      payloadDigest: input.payloadDigest,
    });
    heldAt = Date.now();
    holdTimer = setTimeout(end, 10000);
    phase = 'held';
    display.textContent = JSON.stringify(frozen);
    status.textContent = 'Authorization: held.';
    arm.disabled = false;
    return deny();
  }
  if (
    !frozen ||
    input.submissionId !== frozen.submissionId ||
    input.payloadDigest !== frozen.payloadDigest
  ) {
    end();
    return deny();
  }
  if (phase !== 'armed') return deny();
  // A delayed reply, rejection or duplicate callback never restores the lease.
  phase = 'spent';
  clearTimeout(holdTimer);
  status.textContent = 'Authorization: spent.';
  return authorize(frozen);
};
const client = BugDrop.init({
  applicationId: application,
  widgetUrl: widget,
  button: false,
  richReports: { sessionProvider },
  tokenProvider,
});
arm.addEventListener('click', () => {
  if (!live() || phase !== 'held') return;
  phase = 'armed';
  status.textContent = 'Authorization: armed.';
  arm.disabled = true;
});
button.textContent = 'Allow a test report and open BugDrop';
button.addEventListener('click', () => {
  consent = true;
  if (live() && phase !== 'spent') void client.open().catch(end);
});
void client.ready.then(() => {
  if (!signal.aborted) button.disabled = false;
}, end);
