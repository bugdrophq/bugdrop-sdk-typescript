import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { installConsumer, installPreviousBrowser } from './integration/packed-consumer.mjs';
import { sha256 } from './integration/verified-script.mjs';
import { qualifyPackedBrowser, qualifyReleaseCandidate } from './widget-release/browser.mjs';
import {
  requireSha256,
  stableWidgetAlias,
  validateWidgetReleaseReceipt,
} from './widget-release/receipt.mjs';

const [receiptPath, approvedSha, previousArchive, previousSha, approvedAliasSha, ...options] =
  process.argv.slice(2);
if (
  ![receiptPath, approvedSha, previousArchive, previousSha, approvedAliasSha].every(Boolean) ||
  (options.length && (options.length !== 1 || options[0] !== '--preflight-override'))
) {
  throw new Error(
    'Usage: qualify:widget-release -- <host-receipt.json> <approved-pin-sha256> <previous-browser.tgz> <previous-browser-sha256> <approved-alias-sha256> [--preflight-override]'
  );
}
const release = validateWidgetReleaseReceipt(JSON.parse(await readFile(receiptPath)), approvedSha);
const previousSha256 = requireSha256(previousSha);
const legacyAsset = { url: stableWidgetAlias, sha256: requireSha256(approvedAliasSha) };
const preflightOverride = options[0] === '--preflight-override';
const previous = await installPreviousBrowser(resolve(previousArchive), previousSha256);
try {
  const current = await installConsumer(resolve(import.meta.dirname, '..'));
  try {
    const browser = await chromium.launch();
    try {
      const candidate = await qualifyReleaseCandidate(browser, current, release, {
        preflightOverride,
      });
      const legacy = await qualifyPackedBrowser(browser, previous, legacyAsset, {
        useOverride: false,
        presentation: false,
      });
      console.log(
        JSON.stringify(
          {
            schemaVersion: 1,
            kind: candidate.kind,
            release,
            candidate: {
              version: current.versions.browser,
              tarballSha256: sha256(await readFile(current.browserArchive)),
              resolution: candidate.resolution,
              entries: candidate.entries,
            },
            previous: {
              version: previous.versions.browser,
              tarballSha256: previousSha256,
              ...legacyAsset,
              entries: legacy,
            },
          },
          null,
          2
        )
      );
    } finally {
      await browser.close();
    }
  } finally {
    await current.close();
  }
} finally {
  await previous.close();
}
