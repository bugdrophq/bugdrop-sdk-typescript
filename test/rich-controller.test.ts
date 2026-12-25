// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import type { ManagedWidgetAPI } from '../packages/browser/src/index.js';
import api from '../packages/contracts/fixtures/widget-public-api.v1.json';
const options = {
  applicationId: '40000000-0000-4000-8000-000000000001',
  tokenProvider: vi.fn(),
  richReports: { sessionProvider: () => null },
};
beforeEach(() => {
  vi.resetModules();
  document.head.innerHTML = '';
  delete window.BugDrop;
});
function install(script: HTMLScriptElement, ack = true) {
  const widget = Object.fromEntries(
    [...api.methods, 'registerFlow', 'registerVariant'].map((k) => [k, vi.fn()])
  );
  Object.assign(window, { BugDrop: widget });
  const current = vi.spyOn(document, 'currentScript', 'get').mockReturnValue(script);
  if (ack)
    expect(
      script.dispatchEvent(
        new CustomEvent('bugdrop:rich-ready', { detail: 'rich-v1', cancelable: true })
      )
    ).toBe(false);
  window.dispatchEvent(new Event('bugdrop:ready'));
  current.mockRestore();
  script.dispatchEvent(new Event('load'));
  return widget;
}
it('requires a distinct negotiated contract and delegates registrations synchronously after ready', async () => {
  const { BugDrop } = await import('../packages/browser/src/index.js');
  const client = BugDrop.init(options);
  const script = document.scripts[0]!;
  expect(script.dataset.contractVersion).toBe('2');
  expect(script.dataset.sessionProvider).not.toBe(script.dataset.authTokenProvider);
  expect(() => client.registerFlow({} as never)).toThrow(/ready/);
  const widget = install(script);
  await client.ready;
  for (const key of ['registerVariant', 'registerFlow'] as const) {
    const config = { id: 'sample' } as never;
    const handle = { open: vi.fn() };
    widget[key]!.mockReturnValue(handle);
    expect(client[key](config)).toBe(handle);
    expect(widget[key]).toHaveBeenCalledExactlyOnceWith(config);
  }
  expect(() =>
    BugDrop.init({ applicationId: options.applicationId, tokenProvider: options.tokenProvider })
  ).toThrow();
  expect(() =>
    BugDrop.init({ ...options, richReports: { sessionProvider: () => null } })
  ).toThrow();
});
it('rejects missing rich acknowledgment and revokes both callbacks', async () => {
  const { BugDrop } = await import('../packages/browser/src/index.js');
  const client = BugDrop.init(options);
  const script = document.scripts[0]!;
  const widget = install(script, false);
  await expect(client.ready).rejects.toThrow(/rich/);
  expect(script.isConnected).toBe(false);
  for (const key of ['sessionProvider', 'authTokenProvider'])
    expect(Reflect.get(window, script.dataset[key]!)).toBeUndefined();
  expect(widget.open).not.toHaveBeenCalled();
});
it('does not infer rich support on a V1 mount', async () => {
  const { BugDrop } = await import('../packages/browser/src/index.js');
  const client = BugDrop.init({
    applicationId: options.applicationId,
    tokenProvider: options.tokenProvider,
  });
  const widget = install(document.scripts[0]!, false);
  await client.ready;
  expect(() => client.registerVariant({} as never)).toThrow(/rich/);
  expect(widget.registerVariant).not.toHaveBeenCalled();
});

it('opt-in acknowledges rich reports without requiring presentation and preserves gesture timing', async () => {
  const { BugDropOptIn } = await import('../packages/browser/src/opt-in.js');
  const client = BugDropOptIn.init({
    applicationId: options.applicationId,
    richReports: options.richReports,
    tokenProviderWithMetadata: vi.fn(),
  });
  const widget = install(document.scripts[0]!);
  await client.ready;
  const promise = client.close();
  expect(widget.close).toHaveBeenCalledOnce();
  await promise;
});
it('refuses malformed rich options before attaching a provider', async () => {
  const { BugDrop } = await import('../packages/browser/src/index.js');
  expect(() => BugDrop.init({ ...options, applicationId: 'not-a-uuid' })).toThrow(/UUID/);
  expect(() =>
    BugDrop.init({
      ...options,
      richReports: { ...options.richReports, other: true } as typeof options.richReports,
    })
  ).toThrow(/unsupported/);
  expect(document.scripts.length).toBe(0);
});

it('reads a class getter for rich opt-in rather than losing it in a rest copy', async () => {
  const { BugDropOptIn } = await import('../packages/browser/src/opt-in.js');
  class Options {
    applicationId = options.applicationId;
    tokenProviderWithMetadata = vi.fn();
    get richReports() {
      return options.richReports;
    }
  }
  const client = BugDropOptIn.init(new Options());
  const script = document.scripts[0]!;
  const version = script.dataset.contractVersion;
  script.dispatchEvent(new Event('error'));
  await expect(client.ready).rejects.toThrow();
  expect(version).toBe('2');
});
it('publishes no callbacks if the browser refuses script URL assignment', async () => {
  const { BugDrop } = await import('../packages/browser/src/index.js');
  const globals = () => Object.keys(window).filter((name) => name.startsWith('__bugdropSdk'));
  const before = globals();
  const setter = vi.spyOn(HTMLScriptElement.prototype, 'src', 'set').mockImplementation(() => {
    throw new TypeError('Trusted Types');
  });
  try {
    expect(() => BugDrop.init(options)).toThrow(/Trusted Types/);
  } finally {
    setter.mockRestore();
  }
  expect(globals()).toEqual(before);
});
it('refuses rich readiness for a directly constructed V1 controller', async () => {
  const { BugDropController } = await import('../packages/browser/src/index.js');
  const legacy = Object.fromEntries(api.methods.map((key) => [key, vi.fn()]));
  const v1 = legacy as unknown as ManagedWidgetAPI;
  // @ts-expect-error A V1 object is not enough to construct a rich controller.
  const client = new BugDropController(Promise.resolve(v1), true);
  await expect(client.ready).rejects.toThrow(/rich/);
});
it('revokes both callbacks if attaching the script throws', async () => {
  const { BugDrop } = await import('../packages/browser/src/index.js');
  const globals = () => Object.keys(window).filter((name) => name.startsWith('__bugdropSdk'));
  const before = globals();
  const attach = vi.spyOn(document.head, 'appendChild').mockImplementation(() => {
    throw new Error('blocked');
  });
  try {
    await expect(BugDrop.init(options).ready).rejects.toThrow(/Unable to load/);
  } finally {
    attach.mockRestore();
  }
  expect(globals()).toEqual(before);
});
it('preserves call order across the readiness microtask', async () => {
  const { BugDropController } = await import('../packages/browser/src/index.js');
  const calls: string[] = [];
  const widget = Object.fromEntries(api.methods.map((key) => [key, () => calls.push(key)]));
  const client = new BugDropController(Promise.resolve(widget as never));
  const opened = client.open();
  await Promise.resolve();
  const closed = client.close();
  await Promise.all([opened, closed]);
  expect(calls).toEqual(['open', 'close']);
});
