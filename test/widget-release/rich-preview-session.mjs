import assert from 'node:assert/strict';

// Recreate the object on each lookup, retaining only storage for the requested ID.
export function fixtureNamespace(FixtureState) {
  const stores = new Map();
  return {
    idFromName: (name) => name,
    get(id) {
      if (!stores.has(id)) stores.set(id, new Map());
      const store = stores.get(id);
      const storage = {
        get: (key) => store.get(key),
        put: (key, value) => store.set(key, value),
        transaction: (fn) => fn(storage),
      };
      return new FixtureState({ storage });
    },
  };
}

export async function signIn(run, env, client, changes) {
  const origin = env.FIXTURE_ORIGIN;
  const login = await run(
    '/login',
    {
      method: 'POST',
      headers: { origin, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'password=' + env.OPERATOR_PASSWORD,
    },
    changes
  );
  assert.equal(login.status, 303);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const html = await run('/', { headers: { cookie } }, changes);
  assert.equal(html.headers.get('x-bugdrop-widget'), env.widgetSha256);
  const text = await html.text();
  assert.ok(!text.includes(env.OPERATOR_PASSWORD) && !text.includes(env.BUGDROP_API_KEY));
  assert.ok(!client.includes(env.BUGDROP_API_KEY) && !client.includes('consumeRichV1'));
  const csrf = text.match(/data-csrf="([^"]+)"/)[1];
  const script = await run('/fixture.js', { headers: { cookie } }, changes);
  assert.equal(script.status, 200);
  assert.deepEqual(Buffer.from(await script.arrayBuffer()), client);
  const headers = {
    cookie,
    origin,
    'sec-fetch-site': 'same-origin',
    'content-type': 'application/json',
    'x-bugdrop-csrf-token': csrf,
  };
  return { text, headers, csrf };
}
