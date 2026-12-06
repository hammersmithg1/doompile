import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  ALLOW_TTL, INTENT_TTL, MAX_RECENT, allowRule, destinationURL, freshEntries,
  isAddressQuery, isSearchAction, normalizeProvider, sameNavigation, searchQuery, shouldKeepOriginal,
} from '../Resources/routing.mjs';

const matchers = JSON.parse(await readFile(new URL('../Resources/search-rules.json', import.meta.url), 'utf8'));

test('all destinations preserve the exact decoded query including quotes, plus signs and Unicode', () => {
  const query = '  "Москва" \\ + & ? # 100% 🧑‍🚀\nещё  ';
  for (const [provider, parameter] of [
    ['chatgpt', 'q'], ['claude', 'q'], ['perplexity', 'q'], ['google', 'q'], ['yandex', 'text'],
  ]) {
    const url = new URL(destinationURL(provider, query));
    assert.equal(url.searchParams.get(parameter), query, provider);
  }
  const alice = new URL(destinationURL('alice', query));
  assert.equal(alice.hostname, 'alice.yandex.ru');
  assert.deepEqual(JSON.parse(alice.searchParams.get('alice_deeplink')), { text: query });
  assert.equal(alice.searchParams.get('new_chat'), '1');
  assert.equal(decodeURIComponent(new URL(destinationURL('giga', query)).hash.slice('#doompile-search='.length)), query);
});

test('no selection and unknown settings preserve the system search', () => {
  for (const provider of ['system', undefined, null, '', 'future-provider']) {
    assert.equal(normalizeProvider(provider), 'system');
    assert.equal(destinationURL(provider, 'query'), null);
    assert.equal(shouldKeepOriginal({ provider, query: 'query' }), true);
  }
});

test('homepages, unrelated URLs and empty searches have no transferable query', () => {
  for (const url of [
    'https://google.com/', 'https://google.com/search?q=', 'https://google.com/search?q=+++',
    'https://google.com/search?q=%20%20', 'https://google.com/search?q=%0A',
    'https://google.com.evil.example/search?q=hello', 'https://giga.chat/?q=hello',
  ]) assert.equal(searchQuery(url, matchers), null, url);
  assert.equal(searchQuery('https://google.com/search?q=a%252Bb+c%2Bd', matchers), 'a%2Bb c+d');
});

test('form intent is accepted only for known search actions without reading form fields', () => {
  for (const action of ['https://google.com/search', 'https://ya.ru/search/touch/',
    'https://duckduckgo.com/', 'https://search.yahoo.com/search']) {
    assert.equal(isSearchAction(action, matchers), true, action);
  }
  for (const action of ['https://google.com/', 'https://example.com/login', 'https://giga.chat/',
    'https://google.com.evil.example/search', 'https://accounts.google.com/search']) {
    assert.equal(isSearchAction(action, matchers), false, action);
  }
});

test('trusted website intent, web referrers, reload and history navigation bypass routing', () => {
  const base = { provider: 'giga', query: 'query' };
  assert.equal(shouldKeepOriginal(base), false);
  for (const context of [
    { intent: { url: 'https://google.com/search?q=query' } },
    { referrer: 'https://example.com/article' }, { referrer: 'http://google.com/' },
    { navigationType: 'reload' }, { navigationType: 'back_forward' }, { query: null },
  ]) assert.equal(shouldKeepOriginal({ ...base, ...context }), true);
  assert.equal(shouldKeepOriginal({ ...base, referrer: 'safari-web-extension://example/route.html' }), false);
});

test('same-provider regional results retain their exact original URL', () => {
  for (const [provider, source] of [
    ['google', 'https://google.ru/search?client=safari&q=hello&hl=ru'],
    ['google', 'https://www.google.co.uk/search?q=hello'],
    ['yandex', 'https://ya.ru/search/touch/?text=hello&lr=2'],
    ['yandex', 'https://yandex.ru/search?text=hello'],
  ]) assert.equal(shouldKeepOriginal({ provider, source, query: 'hello' }), true);
  assert.equal(shouldKeepOriginal({ provider: 'giga', source: 'https://google.ru/search?q=hello', query: 'hello' }), false);
});

test('a deliberate address treated as a browser search remains stock', () => {
  for (const query of ['google.com', 'www.google.com/path?q=value', 'https://giga.chat/', 'https://intranet',
    'пример.рф', '127.0.0.1:8080', 'localhost:3000', 'https://[::1]/']) {
    assert.equal(isAddressQuery(query), true, query);
    assert.equal(shouldKeepOriginal({ provider: 'giga', query }), true, query);
  }
  for (const query of ['hello', 'погода в Москве', 'google.com news', 'what is https://example.com']) {
    assert.equal(isAddressQuery(query), false, query);
  }
});

test('short-lived allow rules match the exact URL and prevent Google/Yandex destination loops', () => {
  for (const provider of ['google', 'yandex']) {
    const target = destinationURL(provider, 'a+b & (c) [d] . * ? $');
    const rule = allowRule(100001, target);
    assert.equal(rule.condition.tabIds, undefined, 'Safari does not support DNR tabIds');
    assert.equal(rule.action.type, 'allow');
    const filter = new RegExp(rule.condition.regexFilter);
    assert.equal(filter.test(target), true);
    assert.equal(filter.test(`${target}#section`), true);
    assert.equal(filter.test(`${target}&more=1`), false);
    assert.equal(filter.test(target.replace('search?', 'searching?')), false);
  }
});

test('system fallback keeps original bytes and optional fragments', () => {
  const source = 'https://www.google.com/search?client=safari&q=a+b%2Bc&x=%2520#original';
  assert.equal(searchQuery(source, matchers), 'a b+c');
  const bypass = allowRule(100002, source);
  assert.equal(new RegExp(bypass.condition.regexFilter).test(source), true);
  assert.equal(sameNavigation(source, source.split('#')[0]), true);
  assert.equal(sameNavigation(source, source.replace('client=safari', 'client=other')), false);
});

test('navigation intent and temporary bypass lists expire and stay bounded', () => {
  const now = 100000;
  const entries = [{ at: now - INTENT_TTL }, { at: now - 1 }, { at: now + 1 }, { at: NaN }];
  assert.deepEqual(freshEntries(entries, now, INTENT_TTL), [{ at: now - 1 }]);
  assert.equal(freshEntries(Array.from({ length: 300 }, (_, id) => ({ id, at: now })), now, ALLOW_TTL).length, MAX_RECENT);
});
