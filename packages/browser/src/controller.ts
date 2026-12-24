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

  async open(): Promise<void> {
    (this.#loaded ?? (await this.#apiPromise)).open();
  }

  async close(): Promise<void> {
    (this.#loaded ?? (await this.#apiPromise)).close();
  }

  async hide(): Promise<void> {
    (this.#loaded ?? (await this.#apiPromise)).hide();
  }

  async show(): Promise<void> {
    (this.#loaded ?? (await this.#apiPromise)).show();
  }

  async isOpen(): Promise<boolean> {
    return (this.#loaded ?? (await this.#apiPromise)).isOpen();
  }

  async isButtonVisible(): Promise<boolean> {
    return (this.#loaded ?? (await this.#apiPromise)).isButtonVisible();
  }

  async setTheme(mode: BugDropTheme): Promise<void> {
    (this.#loaded ?? (await this.#apiPromise)).setTheme(mode);
  }
}
