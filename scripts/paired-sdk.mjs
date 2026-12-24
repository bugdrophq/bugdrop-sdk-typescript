import { inspectArchive } from './widget-release/classify.mjs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { installConsumer, installBrowserArchive } from './integration/packed-consumer.mjs';
import { sha256 } from './integration/verified-script.mjs';

const [widgetRoot, script, out, prior, legacy] = process.argv.slice(2);
const spec = resolve(widgetRoot, 'scripts/parity/paired.mjs');
assert.equal(
  sha256(await readFile(spec)),
  '0daefeaa08095052204bb5e6b8458c59583957f1d8772ab2d9491fc7b2af9d46'
);
assert.equal(
  sha256(await readFile(script)),
  '2bf6ccf580772dec48dd7b4f612b1d0e4586baa9057a8884f0df1f7b63480f98'
);
const { paired } = await import(pathToFileURL(spec).href);
const consumer = await installConsumer(process.cwd());
try {
  console.log('packed SDK', sha256(await readFile(consumer.browserArchive)));
  for (const opt of [false, true]) {
    const code = await bundle(consumer, opt);
    console.log('loader bytes', Buffer.byteLength(code));
    assert.ok(prior && legacy, 'Both historical artifacts are required');
    await compatibility(opt, code);
    await paired(script, join(out, opt ? 'opt-in' : 'root'), ({ app, locale, origin }) =>
      host(code, opt, app, locale, origin)
    );
  }
} finally {
  await consumer.close();
}

async function bundle(archive, opt) {
  const entry = opt ? '@bugdrophq/bugdrop/opt-in' : '@bugdrophq/bugdrop';
  const { outputFiles } = await build({
    stdin: {
      contents: `import { ${opt ? 'BugDropOptIn' : 'BugDrop'} as SDK } from '${entry}';window.Client=SDK;`,
      resolveDir: archive.directory,
    },
    bundle: true,
    platform: 'browser',
    write: false,
  });
  return outputFiles[0].text;
}

// The shared cases drive window.BugDrop. Point that test harness at the packed
// controller only after it has captured the actual Widget API.
function host(code, opt, app, locale, origin) {
  return `<!DOCTYPE html><html lang="${locale}"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="height:200vh"><main id="slot">Synthetic page</main>
 <script>${code}</script><script>
 window.session=new AbortController();
 window.consent=true;
 window.original=console.log;
 window.bindings=[];
 window.captures=0;
 const encode=HTMLCanvasElement.prototype.toDataURL;
 HTMLCanvasElement.prototype.toDataURL=function(...args){window.captures++;return encode.apply(this,args)};
 window.records=[];
 const send=window.fetch.bind(window);
 window.fetch=async (url,init)=>{
 if(init?.body instanceof Blob) records.push(Array.from(new Uint8Array(await init.body.arrayBuffer())));
 return send(url,init);
 };
 const client=Client.init({
 applicationId:'${app}',widgetUrl:'${origin}/proxy/widget.js',
 richReports:{sessionProvider:()=>({signal:session.signal,reportConsent:consent})},
 async ${opt ? 'tokenProviderWithMetadata' : 'tokenProvider'}(binding,metadata){
 if(${opt} !== !!metadata) throw Error('metadata mismatch');
 bindings.push(binding);
 return {schemaVersion:1,token:await (window.pendingAuth??'synthetic'),expiresAt:new Date(Date.now()+240000).toISOString()};
 }});
 client.ready.then(()=>{window.BugDrop=client});
 </script></body></html>`;
}

async function compatibility(opt, code) {
  const { chromium } = createRequire(spec)('@playwright/test');
  const browser = await chromium.launch();
  try {
    const old = await installBrowserArchive(
      prior,
      '2dee87066238e4363288403669cd406c67642eacb769b218cdf135de9f395fad',
      '@bugdrophq/bugdrop'
    );
    try {
      const previous = await bundle(old, opt);
      const pin = 'ade0221c97c51cc1b9cd28584a4b1b5577d9be1c02218b0739b5563f12fb7ab0';
      assert.equal(sha256(await readFile(legacy)), pin);
      const changedDefault = inspectArchive(consumer.browserArchive).pin !== pin;
      for (const [client, asset, rich] of [
        [previous, script, false],
        [code, legacy, false],
        [code, legacy, true],
        [code, script, false],
      ]) {
        const page = await browser.newPage({ serviceWorkers: 'block' });
        const seen = [];
        const url =
          asset === legacy
            ? `https://widget.bugdrop.dev/widget.managed.${pin}.js`
            : 'https://bugdrop.localhost/proxy/widget.js';
        await page.route('**/*', (route) => {
          const request = route.request();
          seen.push(request.method() + ' ' + request.url());
          if (request.url() === 'https://bugdrop.localhost/')
            return route.fulfill({
              contentType: 'text/html',
              body: '<!doctype html><body></body>',
            });
          if (request.url() === url)
            return route.fulfill({ contentType: 'application/javascript', path: asset });
          return route.abort();
        });
        await page.goto('https://bugdrop.localhost/');
        await page.addScriptTag({ content: client });
        const result = await page.evaluate(
          async ({ opt, rich, override }) => {
            const client = globalThis.Client.init({
              applicationId: '40000000-0000-4000-8000-000000000001',
              ...(override ? { widgetUrl: override } : {}),
              [opt ? 'tokenProviderWithMetadata' : 'tokenProvider']: () => {
                throw Error('unexpected authorization');
              },
              ...(rich ? { richReports: { sessionProvider: () => null } } : {}),
            });
            try {
              await client.ready;
            } catch (error) {
              return error.message;
            }
            await client.open();
            const open = await client.isOpen();
            await client.close();
            return open;
          },
          { opt, rich, override: asset === script || changedDefault ? url : null }
        );
        if (rich) assert.match(result, /rich reports/);
        else assert.equal(result, true);
        assert.deepEqual(seen, ['GET https://bugdrop.localhost/', 'GET ' + url]);
        await page.close();
      }
    } finally {
      await old.close();
    }
  } finally {
    await browser.close();
  }
}
