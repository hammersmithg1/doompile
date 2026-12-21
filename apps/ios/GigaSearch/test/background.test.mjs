import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { build } from 'esbuild';

const resources = new URL('../Resources/', import.meta.url);
const matchers = JSON.parse(await readFile(new URL('search-rules.json', resources), 'utf8'));
const background = (await build({
  entryPoints: [fileURLToPath(new URL('background.js', resources))],
  bundle: true, write: false, format: 'iife', platform: 'browser',
})).outputFiles[0].text;
const origin = 'safari-web-extension://background-recovery/';
const stateKey = 'agenticSearch.navigation.v1';

function worker(t, { fail = {}, failAt = {}, storage = {}, contains = async () => true,
  native = async () => ({ provider: 'giga' }) } = {}) {
  const calls = {};
  const timers = new Set();
  let listener;
  let dynamicRules = [];
  let sessionRules = [];
  const operation = name => {
    calls[name] = (calls[name] ?? 0) + 1;
    if (failAt[name] === calls[name]) throw new Error(`transient ${name} failure`);
    if (fail[name] > 0) {
      fail[name]--;
      throw new Error(`transient ${name} failure`);
    }
  };
  const event = { addListener() {} };
  const browser = {
    runtime: {
      getURL: path => `${origin}${path}`,
      onMessage: { addListener: callback => { listener = callback; } },
      sendNativeMessage: native,
    },
    storage: { session: {
      get: async key => { operation('storageGet'); return structuredClone({ [key]: storage[key] }); },
      set: async value => { operation('storageSet'); Object.assign(storage, structuredClone(value)); },
    } },
    declarativeNetRequest: {
      getDynamicRules: async () => { operation('getDynamicRules'); return dynamicRules; },
      updateDynamicRules: async ({ addRules = [], removeRuleIds = [] }) => {
        operation('updateDynamicRules');
        dynamicRules = dynamicRules.filter(rule => !removeRuleIds.includes(rule.id)).concat(addRules);
      },
      getSessionRules: async () => { operation('getSessionRules'); return sessionRules; },
      updateSessionRules: async ({ addRules = [], removeRuleIds = [] }) => {
        operation('updateSessionRules');
        sessionRules = sessionRules.filter(rule => !removeRuleIds.includes(rule.id)).concat(addRules);
      },
    },
    webNavigation: { onBeforeNavigate: event, onCommitted: event },
    tabs: { onRemoved: event },
    permissions: { onAdded: event, contains },
  };
  runInNewContext(background, {
    browser, URL, URLSearchParams, crypto: webcrypto,
    fetch: async () => { operation('fetchMatchers'); return { json: async () => structuredClone(matchers) }; },
    setTimeout: (callback, delay) => {
      const timer = setTimeout(callback, delay);
      timers.add(timer);
      return timer;
    },
    clearTimeout: timer => { timers.delete(timer); clearTimeout(timer); },
  });
  t.after(() => { for (const timer of timers) clearTimeout(timer); });
  const route = (query = 'проверка после пробуждения', tabId = 1) => listener({
    type: 'route', source: `https://www.google.com/search?q=${encodeURIComponent(query)}`,
    navigationType: 'navigate',
  }, { url: `${origin}route.html`, tab: { id: tabId } });
  const pending = tabId => listener({ type: 'gigaHandoff', action: 'read' }, {
    url: 'https://giga.chat/', tab: { id: tabId }, frameId: 0,
  });
  const intent = (query, tabId) => listener({ type: 'navigationIntent', kind: 'link',
    url: `https://www.google.com/search?q=${encodeURIComponent(query)}`,
  }, { url: 'https://www.google.com/', tab: { id: tabId } });
  return { route, pending, intent, calls, fail, failAt, storage, listener };
}

test('popup distinguishes an empty or late native reply from the system setting', async t => {
  const never = new Promise(() => {});
  const replies = [never, undefined, {}, { provider: 'unrecognised' },
    { provider: 'system', unavailable: true }, { provider: 'system' }, { provider: 'giga' }];
  const background = worker(t, { native: async () => replies.shift() });
  const read = url => background.listener({ type: 'getSettings' }, { url });
  assert.equal(read('https://example.invalid/popup.html'), undefined);
  assert.equal(read(origin + 'popup.html.invalid'), undefined);
  for (let i = 0; i < 5; i++) {
    const response = await read(origin + 'popup.html');
    assert.equal(response.unavailable, true, 'popup must not invent a selection');
  }
  for (const provider of ['system', 'giga']) {
    const reply = await read(origin + 'popup.html');
    assert.equal(reply.provider, provider);
    assert.equal(reply.unavailable, undefined);
  }
  const route = await read(origin + 'route.html');
  assert.equal(route.provider, 'system');
  assert.equal(route.unavailable, undefined);
  assert.equal(replies.length, 0);
});

test('a direct article marker still needs access to GigaChat and a top-level sender', async t => {
  const checks = [];
  let allowed = false;
  const background = worker(t, { contains: async ({ origins }) => {
    checks.push(...origins);
    return origins[0] === '<all_urls>' || allowed;
  } });
  const sender = { url: 'https://giga.chat/blog/en/posts/example', tab: { id: 8 }, frameId: 0 };
  const request = { type: 'gigaHandoff', action: 'read', marker: 'probe' };
  for (const other of [{ ...sender, frameId: 1 }, { ...sender, url: 'https://giga.chat.example/' }]) {
    assert.equal(await background.listener(request, other), undefined);
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal((await background.listener(request, sender)).error, 'permission-unavailable');
  }
  assert.equal(background.storage[stateKey].handoffs.length, 0);
  allowed = true;
  const { pending } = await background.listener(request, sender);
  assert.equal(pending.phase, 'ready');
  assert.equal(pending.query, request.marker);
  assert.equal((await background.pending(8)).pending.id, pending.id);
  assert.equal((await background.pending(9)).pending, null);
  assert.deepEqual(checks, Array(7).fill('https://giga.chat/*'));
});

for (const stage of ['storageGet', 'storageSet', 'fetchMatchers', 'getDynamicRules',
  'updateDynamicRules', 'getSessionRules']) {
  test(`a failed ${stage} on wake does not disable subsequent searches`, async t => {
    const background = worker(t, { fail: { [stage]: 1 } });
    assert.equal((await background.route()).error, 'routing-unavailable');
    const recovered = await background.route('повтор без перезапуска Safari');
    assert.equal(recovered.url, 'https://giga.chat/#doompile-search=' + encodeURIComponent('повтор без перезапуска Safari'));
    assert.ok(background.calls[stage] >= 2);
    assert.equal((await background.pending(1)).pending.query, 'повтор без перезапуска Safari');
  });
}

test('a later session write failure leaves the next search operational', async t => {
  const background = worker(t);
  assert.ok((await background.route()).url);
  background.fail.storageSet = 1;
  assert.equal((await background.route('неудачный запрос')).error, 'routing-unavailable');
  const recovered = await background.route('следующий запрос');
  assert.equal(recovered.url, 'https://giga.chat/#doompile-search=' + encodeURIComponent('следующий запрос'));
  assert.equal((await background.pending(1)).pending.query, 'следующий запрос');
});

for (const failingWrite of [2, 4]) {
  test(`an organic navigation stays organic after routing write ${failingWrite} fails`, async t => {
    const background = worker(t);
    assert.ok((await background.route('первый запрос')).url);
    const query = 'перешел по ссылке';
    await background.intent(query, 2);
    background.failAt.storageSet = background.calls.storageSet + failingWrite;
    assert.equal((await background.route(query, 2)).error, 'routing-unavailable');
    const result = await background.route(query, 2);
    assert.equal(result.url, 'https://www.google.com/search?q=' + encodeURIComponent(query));
    assert.equal((await background.pending(2)).pending, null);
  });
}

test('a lost successful reply can be retried without hijacking an organic navigation', async t => {
  const background = worker(t);
  const query = 'переход по ссылке';
  await background.intent(query, 2);
  // The route completes, but its sender can lose the response before replacing
  // the extension page. A duplicate request must preserve the same destination.
  const first = await background.route(query, 2);
  const retried = await background.route(query, 2);
  const expected = 'https://www.google.com/search?q=' + encodeURIComponent(query);
  assert.equal(first.url, expected);
  assert.equal(retried.url, expected);
  assert.equal((await background.pending(2)).pending, null);
});

test('recovery after a worker restart preserves older tab handoffs and serializes new searches', async t => {
  const original = worker(t);
  assert.ok((await original.route('запрос до сна', 10)).url);
  const restarted = worker(t, { storage: original.storage, fail: { getDynamicRules: 1 } });
  assert.equal((await restarted.route('пробуждение', 20)).error, 'routing-unavailable');
  const results = await Promise.all([
    restarted.route('вторая вкладка', 20), restarted.route('третья вкладка', 30),
  ]);
  assert.ok(results.every(result => result.url));
  for (const [tabId, query] of [[10, 'запрос до сна'], [20, 'вторая вкладка'], [30, 'третья вкладка']]) {
    const response = await restarted.pending(tabId);
    assert.equal(response.pending.query, query);
    assert.equal(response.pending.phase, 'ready');
  }
  assert.equal(original.storage[stateKey].handoffs.length, 3);
});
