import type {
  ManagedWidgetAPI as HostedWidgetApi,
  SessionProvider,
  RichWidgetAPI,
} from './widget-rich.generated.js';
import { BugDropController, hasRegistrations } from './controller.js';
export { BugDropController };
import { version as SDK_VERSION } from '../package.json';
import { validateServiceUrl } from './widget-url.js';
import {
  acceptPresentationEvent,
  PRESENTATION_READY_EVENT,
  serializePresentation,
} from './presentation.js';
import type { BugDropPresentation } from './widget-presentation.generated.js';
import {
  BUGDROP_CONTRACT_VERSION,
  parseSubmissionBinding,
  parseUsableSubmissionCapability,
  type SubmissionCapability,
  type SubmissionBinding,
} from '../../contracts/src/index.js';

const DEFAULT_WIDGET_URL =
  'https://widget.bugdrop.dev/widget.managed.ade0221c97c51cc1b9cd28584a4b1b5577d9be1c02218b0739b5563f12fb7ab0.js';
const DEFAULT_LOAD_TIMEOUT_MS = 10_000;

export type BugDropTheme = 'light' | 'dark' | 'auto';
export type BugDropPosition = 'bottom-right' | 'bottom-left';
export type SubmissionTokenProvider = (
  binding: SubmissionBinding
) => SubmissionCapability | Promise<SubmissionCapability>;

export interface BugDropBrowserOptions {
  applicationId: string;
  tokenProvider: SubmissionTokenProvider;
  widgetUrl?: string;
  loadTimeoutMs?: number;
  theme?: BugDropTheme;
  position?: BugDropPosition;
  button?: boolean;
  presentation?: BugDropPresentation;
  richReports?: { sessionProvider: SessionProvider };
}

// Keep loader internals local: applications may declare their own direct-widget API.
function widgetWindow() {
  return window as unknown as {
    BugDrop?: unknown;
    [key: `__bugdropSdkSession_${string}`]: SessionProvider | undefined;
    [key: `__bugdropSdkTokenProvider_${string}`]:
      ((binding: SubmissionBinding) => Promise<string>) | undefined;
  };
}

let providerSequence = 0;
let activeController: BugDropController | undefined;
let activeApplicationId: string | undefined;
let activeMode: 'classic' | 'opt-in' | undefined;
let activePresentation: string | undefined;
let initializing = false;

let activeSession: SessionProvider | undefined;
export function initialize(
  options: BugDropBrowserOptions,
  mode: 'classic' | 'opt-in'
): BugDropController {
  assertBrowserRuntime();
  const session = validateOptions(options);
  const presentation = serializePresentation(options.presentation);
  if (initializing) throw new Error('BugDrop is already initializing');
  if (activeMode && activeMode !== mode) {
    throw new Error('BugDrop initialization modes cannot be mixed');
  }
  if (activeController) {
    if (activeApplicationId !== options.applicationId) {
      throw new Error('BugDrop is already initialized for another Application');
    }
    if (activePresentation !== presentation) {
      throw new Error('BugDrop is already initialized with different presentation configuration');
    }
    if (activeSession !== session)
      throw new Error('BugDrop already initialized with a different report session');
    return activeController;
  }
  if (
    widgetWindow().BugDrop ||
    Array.from(document.scripts).some(
      (script) =>
        script.dataset.repo !== undefined || script.dataset.authTokenProvider !== undefined
    )
  ) {
    throw new Error('A BugDrop widget is already installed on this page');
  }

  let apiPromise: Promise<HostedWidgetApi>;
  initializing = true;
  try {
    apiPromise = loadHostedWidget(options, presentation, session);
  } finally {
    initializing = false;
  }
  activeMode = mode;
  // With a session, finish() requires both the scoped ACK and registration methods.
  activeController = session
    ? new BugDropController(apiPromise as Promise<RichWidgetAPI>, true)
    : new BugDropController(apiPromise);
  activeSession = session;
  activeApplicationId = options.applicationId;
  activePresentation = presentation;
  void apiPromise.catch(() => {
    activeController = undefined;
    activeApplicationId = undefined;
    activeMode = undefined;
    activeSession = undefined;
    activePresentation = undefined;
  });
  return activeController;
}
function loadHostedWidget(
  options: BugDropBrowserOptions,
  presentation?: string,
  session?: SessionProvider
): Promise<HostedWidgetApi> {
  const providerName = `__bugdropSdkTokenProvider_${Date.now()}_${++providerSequence}` as const;
  const script = document.createElement('script');
  const widgetUrl = validateServiceUrl(options.widgetUrl ?? DEFAULT_WIDGET_URL, 'widgetUrl');
  const timeoutMs = options.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS;

  script.src = widgetUrl;
  script.dataset.applicationId = options.applicationId;
  script.dataset.authTokenProvider = providerName;
  script.dataset.contractVersion = session ? '2' : String(BUGDROP_CONTRACT_VERSION);
  script.dataset.sdkVersion = SDK_VERSION;
  if (options.theme) script.dataset.theme = options.theme;
  if (options.position) script.dataset.position = options.position;
  if (options.button !== undefined) script.dataset.button = String(options.button);
  if (presentation !== undefined) script.dataset.presentation = presentation;

  let providerActive = true;
  let richAccepted = false;
  const sessionName = `__bugdropSdkSession_${providerSequence}` as const;
  if (session) {
    script.dataset.sessionProvider = sessionName;
    widgetWindow()[sessionName] = () => (providerActive && richAccepted ? session() : null);
  }
  widgetWindow()[providerName] = async (binding: SubmissionBinding) => {
    let capability: SubmissionCapability;
    try {
      if (!providerActive || (session && !richAccepted)) throw new Error();
      const parsedBinding = parseSubmissionBinding(binding);
      capability = parseUsableSubmissionCapability(await options.tokenProvider(parsedBinding));
      if (!providerActive) throw new Error();
    } catch {
      throw new Error('Unable to authorize BugDrop');
    }

    return capability.token;
  };

  return new Promise<HostedWidgetApi>((resolve, reject) => {
    let settled = false;
    let presentationAccepted = false;
    const timeout = window.setTimeout(
      () => fail('Timed out loading the BugDrop widget'),
      timeoutMs
    );

    const cleanupListeners = () => {
      window.clearTimeout(timeout);
      script.removeEventListener('bugdrop:rich-ready', onRichReady);
      window.removeEventListener('bugdrop:ready', onReady);
      script.removeEventListener(PRESENTATION_READY_EVENT, onPresentationReady);
      script.removeEventListener('error', onError);
      script.removeEventListener('load', onLoad);
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      providerActive = false;
      delete widgetWindow()[providerName];
      if (session) delete widgetWindow()[sessionName];
      script.remove();
      reject(new Error(message));
    };

    const finish = () => {
      if (settled) return;
      const api = widgetWindow().BugDrop;
      if (session && (!richAccepted || !hasRegistrations(api))) {
        fail('The hosted BugDrop widget does not support rich reports');
        return;
      }
      if (!isHostedWidgetApi(api)) {
        fail('The hosted BugDrop widget did not expose a compatible API');
        return;
      }
      settled = true;
      cleanupListeners();
      resolve(api);
    };

    // The global event is shared with direct installations; only this script owns our readiness.
    const onPresentationReady = (event: Event) => {
      if (presentation !== undefined)
        presentationAccepted = acceptPresentationEvent(event, script, presentation);
    };
    const onRichReady = (event: Event) => {
      if (session && acceptPresentationEvent(event, script, 'rich-v1')) richAccepted = true;
    };
    const onReady = () => {
      if (document.currentScript === script && (presentation === undefined || presentationAccepted))
        finish();
    };
    const onError = () => fail('Unable to load the BugDrop widget');
    const onLoad = () => {
      if (presentation === undefined || presentationAccepted) finish();
      else
        fail('The hosted BugDrop widget does not support the requested presentation configuration');
    };

    window.addEventListener('bugdrop:ready', onReady);
    if (session) script.addEventListener('bugdrop:rich-ready', onRichReady);
    if (presentation !== undefined)
      script.addEventListener(PRESENTATION_READY_EVENT, onPresentationReady);
    script.addEventListener('error', onError, { once: true });
    script.addEventListener('load', onLoad, { once: true });
    try {
      document.head.appendChild(script);
    } catch {
      onError();
    }
  });
}

function validateOptions(options: BugDropBrowserOptions): SessionProvider | undefined {
  if (!options || typeof options !== 'object') {
    throw new TypeError('BugDrop.init requires an options object');
  }
  if (
    typeof options.applicationId !== 'string' ||
    options.applicationId.length < 3 ||
    options.applicationId.length > 200 ||
    options.applicationId !== options.applicationId.trim()
  ) {
    throw new TypeError('BugDrop requires a valid public Application ID');
  }
  if (typeof options.tokenProvider !== 'function') {
    throw new TypeError('BugDrop requires a submission token provider');
  }
  if (options.theme !== undefined && !['light', 'dark', 'auto'].includes(options.theme)) {
    throw new TypeError('theme must be light, dark, or auto');
  }
  if (
    options.position !== undefined &&
    !['bottom-right', 'bottom-left'].includes(options.position)
  ) {
    throw new TypeError('position must be bottom-right or bottom-left');
  }
  if (options.button !== undefined && typeof options.button !== 'boolean') {
    throw new TypeError('button must be a boolean');
  }
  const rich = options.richReports;
  const session = rich?.sessionProvider;
  if (rich !== undefined) {
    if (
      typeof session !== 'function' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        options.applicationId
      )
    )
      throw new TypeError('Rich reports require an Application UUID and a session provider');
    assertOnlyKeys(rich, ['sessionProvider']);
  }
  assertOnlyKeys(options, [
    'richReports',
    'applicationId',
    'tokenProvider',
    'widgetUrl',
    'loadTimeoutMs',
    'theme',
    'position',
    'button',
    'presentation',
  ]);
  if (
    options.loadTimeoutMs !== undefined &&
    (!Number.isFinite(options.loadTimeoutMs) || options.loadTimeoutMs <= 0)
  ) {
    throw new TypeError('loadTimeoutMs must be a positive number');
  }
  return session;
}

function assertOnlyKeys(value: object, allowedKeys: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowedKeys.includes(key))) {
    throw new TypeError('BugDrop options contain unsupported fields');
  }
}

function isHostedWidgetApi(value: unknown): value is HostedWidgetApi {
  if (!value || typeof value !== 'object') return false;
  const api = value as Record<string, unknown>;
  return ['open', 'close', 'hide', 'show', 'isOpen', 'isButtonVisible', 'setTheme'].every(
    (method) => typeof api[method] === 'function'
  );
}

function assertBrowserRuntime(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('@bugdrophq/bugdrop must be initialized in a browser');
  }
}
