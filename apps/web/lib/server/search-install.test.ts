import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { aliceQueryUrl, detectSearchBrowser, detectSearchPlatform, providerQueryUrl, providerSearchTemplate, searchInstallConfig } from '../default-search';
import { publishedSearchInstallConfig } from './search-install';

test('browser detection distinguishes Yandex and iOS wrappers before Chrome/Safari', () => {
  assert.equal(detectSearchBrowser('Mozilla Macintosh Chrome/120 Safari/537 YaBrowser/26.11'), 'yandex');
  assert.equal(detectSearchBrowser('Mozilla Macintosh Version/26 Safari/605.1'), 'safari');
  assert.equal(detectSearchBrowser('Mozilla iPhone CriOS/130 Safari/605.1'), 'chrome');
  assert.equal(detectSearchBrowser('Mozilla iPhone FxiOS/140 Safari/605.1'), 'firefox');
  assert.equal(detectSearchBrowser('Mozilla Windows Chrome/130 Safari/537 Edg/130'), null);
  assert.equal(detectSearchPlatform('Mozilla Macintosh Safari/605.1', 5), 'ios');
  assert.equal(detectSearchPlatform('Mozilla Macintosh Safari/605.1', 0), 'mac');
  assert.equal(detectSearchPlatform('Mozilla Linux Android Chrome/130'), 'android');
});

test('install links accept configured HTTPS destinations and never script or credential URLs', () => {
  assert.equal(searchInstallConfig({ DOOMPILE_SEARCH_CHROME_STORE_URL: 'https://chromewebstore.google.com/detail/example/abc' }).chromeStoreUrl,
    'https://chromewebstore.google.com/detail/example/abc');
  for (const url of ['javascript:alert(1)', 'http://chromewebstore.google.com/detail/a', 'https://evil.test/', 'https://user:password@chromewebstore.google.com/detail/a']) {
    assert.equal(searchInstallConfig({ DOOMPILE_SEARCH_CHROME_STORE_URL: url }).chromeStoreUrl, null);
  }
  assert.equal(searchInstallConfig({ DOOMPILE_SEARCH_FIREFOX_INSTALL_URL: 'javascript:alert(1)' }).firefoxInstallUrl, null);
});

test('native search URLs retain the full query and Alice uses JSON-safe fragment bridging', () => {
  const query = 'Москва + & "да" 😀';
  for (const [provider, parameter] of [['chatgpt', 'q'], ['claude', 'q'], ['perplexity', 'q'], ['google', 'q'], ['yandex', 'text']] as const) {
    assert.equal(new URL(providerQueryUrl(provider, query)).searchParams.get(parameter), query);
    assert.ok(providerSearchTemplate(provider).includes('%s'));
  }
  const bridge = new URL(providerQueryUrl('alice', query));
  assert.equal(bridge.search, '');
  assert.equal(new URLSearchParams(bridge.hash.slice(1)).get('q'), query);
  assert.deepEqual(JSON.parse(new URL(aliceQueryUrl(query)).searchParams.get('alice_deeplink')!), { text: query });
  assert.equal(new URL(providerQueryUrl('giga', query, 'http://127.0.0.1:4315')).origin, 'http://127.0.0.1:4315');
});

test('Safari standard-install claim follows the notarized release currently in the public feed', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'doompile-search-install-'));
  try {
    const env = { DOOMPILE_MACOS_RELEASES_DIR: directory };
    const manifest = { platform: 'macos', build: '40.1.1', file: 'Doompile-macOS-40.1.1.zip', notarized: true };
    await writeFile(join(directory, 'release.json'), JSON.stringify(manifest));
    await writeFile(join(directory, 'appcast.xml'), '<rss xmlns:sparkle="urn:sparkle"><channel><item><sparkle:version>40.1.1</sparkle:version><enclosure url="https://example.test/Doompile-macOS-40.1.1.zip"/></item></channel></rss>');
    assert.equal((await publishedSearchInstallConfig(env)).trustedSafariDownload, true);
    await writeFile(join(directory, 'release.json'), JSON.stringify({ ...manifest, build: '40.2.1' }));
    assert.equal((await publishedSearchInstallConfig(env)).trustedSafariDownload, false);
    await writeFile(join(directory, 'release.json'), JSON.stringify({ ...manifest, notarized: false }));
    assert.equal((await publishedSearchInstallConfig(env)).trustedSafariDownload, false);
    await rm(join(directory, 'release.json'));
    assert.equal((await publishedSearchInstallConfig(env)).trustedSafariDownload, false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
