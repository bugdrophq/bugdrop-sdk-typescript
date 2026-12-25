import type {
  ManagedWidgetAPI as HostedWidgetApi,
  RichWidgetAPI,
  FlowConfig,
  VariantConfig,
} from './widget-rich.generated.js';
import type { BugDropTheme } from './loader.js';
export function hasRegistrations(
  api: unknown
): api is Pick<RichWidgetAPI, 'registerFlow' | 'registerVariant'> {
  return (
    !!api &&
    typeof api === 'object' &&
    typeof Reflect.get(api, 'registerFlow') === 'function' &&
    typeof Reflect.get(api, 'registerVariant') === 'function'
  );
}
export class BugDropController {
  readonly ready: Promise<void>;
  readonly #apiPromise: Promise<HostedWidgetApi>;

  #rich?: RichWidgetAPI;
  #loaded?: HostedWidgetApi;
  constructor(apiPromise: Promise<RichWidgetAPI>, rich: true);
  constructor(apiPromise: Promise<HostedWidgetApi>);
  constructor(apiPromise: Promise<HostedWidgetApi>, rich = false) {
    this.#apiPromise = apiPromise.then((api) => {
      if (rich) {
        if (!hasRegistrations(api))
          throw new Error('The hosted BugDrop widget does not support rich reports');
        this.#rich = api;
      }
      this.#loaded = api;
      return api;
    });
    this.ready = this.#apiPromise.then(() => undefined);
  }

  #registrations() {
    if (!this.#loaded) throw new Error('Await BugDrop ready before registration');
    if (!this.#rich) throw new Error('Registration requires rich reports support');
    return this.#rich;
  }

  registerFlow(config: FlowConfig) {
    return this.#registrations().registerFlow(config);
  }

  registerVariant(config: VariantConfig) {
    return this.#registrations().registerVariant(config);
  }

  // Do not let a synchronous gesture overtake an earlier call waiting at readiness.
  #pending = 0;
  async #invoke<T>(invoke: (api: HostedWidgetApi) => T): Promise<T> {
    if (this.#loaded && !this.#pending) return invoke(this.#loaded);
    this.#pending++;
    try {
      return invoke(await this.#apiPromise);
    } finally {
      this.#pending--;
    }
  }

  open(): Promise<void> {
    return this.#invoke((api) => {
      api.open();
    });
  }
  close(): Promise<void> {
    return this.#invoke((api) => {
      api.close();
    });
  }
  hide(): Promise<void> {
    return this.#invoke((api) => {
      api.hide();
    });
  }
  show(): Promise<void> {
    return this.#invoke((api) => {
      api.show();
    });
  }
  isOpen(): Promise<boolean> {
    return this.#invoke((api) => api.isOpen());
  }
  isButtonVisible(): Promise<boolean> {
    return this.#invoke((api) => api.isButtonVisible());
  }
  setTheme(mode: BugDropTheme): Promise<void> {
    return this.#invoke((api) => {
      api.setTheme(mode);
    });
  }
}
