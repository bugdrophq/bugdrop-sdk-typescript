import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export async function launchChromium(t) {
  const playwrightRoot = process.env.BUGDROP_WIDGET_RELEASE_PLAYWRIGHT_ROOT;
  const { chromium } = playwrightRoot
    ? createRequire(resolve(playwrightRoot, 'package.json'))('@playwright/test')
    : await import('@playwright/test');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  return browser;
}
