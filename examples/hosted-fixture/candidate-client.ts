import { BugDrop, createCustomerPolicyTokenProvider } from '@bugdrophq/bugdrop';

const button = document.querySelector<HTMLButtonElement>('#open');
if (!button) throw new Error('Missing fixture launcher');
const { application, widget, csrf } = button.dataset;
if (!application || !widget || !csrf) throw new Error('Missing fixture configuration');
const session = new AbortController();
let consent = false;
// Navigation ends consent. A restored document must not reuse this grant.
window.addEventListener(
  'pagehide',
  () => {
    consent = false;
    session.abort();
    button.disabled = true;
    button.textContent = 'Reload to start a new test session';
  },
  { once: true }
);
const client = BugDrop.init({
  applicationId: application,
  widgetUrl: widget,
  button: false,
  richReports: {
    sessionProvider: () =>
      consent && !session.signal.aborted ? { signal: session.signal, reportConsent: true } : null,
  },
  tokenProvider: createCustomerPolicyTokenProvider(() => csrf, {
    path: '/api/bugdrop-capability/v1',
    signal: session.signal,
  }),
});
button.textContent = 'Allow a test report and open BugDrop';
button.addEventListener('click', () => {
  if (session.signal.aborted) return;
  consent = true;
  void client.open();
});
void client.ready.then(
  () => {
    if (!session.signal.aborted) button.disabled = false;
  },
  () => {
    if (!session.signal.aborted) button.textContent = 'Widget unavailable';
  }
);
