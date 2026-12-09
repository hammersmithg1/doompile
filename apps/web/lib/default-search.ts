export type SearchBrowser = 'safari' | 'chrome' | 'yandex' | 'firefox';
export type SearchPlatform = 'mac' | 'windows' | 'linux' | 'ios' | 'android' | 'unknown';
export const searchProviders = [
  { id: 'giga', name: 'GigaChat', keyword: 'giga' },
  { id: 'chatgpt', name: 'ChatGPT', keyword: 'chatgpt' },
  { id: 'claude', name: 'Claude', keyword: 'claude' },
  { id: 'perplexity', name: 'Perplexity', keyword: 'perplexity' },
  { id: 'google', name: 'Google', keyword: 'google' },
  { id: 'yandex', name: 'Яндекс', keyword: 'yandex' },
  { id: 'alice', name: 'Алиса', keyword: 'alice' },
] as const;
export type SearchProvider = typeof searchProviders[number]['id'];

export type SearchInstallConfig = {
  chromeStoreUrl: string | null;
  firefoxInstallUrl: string | null;
  trustedSafariDownload: boolean;
};

export const searchGatewayPath = '/giga_defaultsearch_demo/search';
export const searchTemplate = `https://doompile.space${searchGatewayPath}#q=%s`;
export const searchFragmentTemplate = `https://doompile.space${searchGatewayPath}#q={searchTerms}`;

export function normalizeSearchProvider(value: unknown): SearchProvider {
  return searchProviders.some(provider => provider.id === value) ? value as SearchProvider : 'giga';
}

export function providerSearchTemplate(provider: SearchProvider, placeholder = '%s'): string {
  switch (provider) {
    case 'chatgpt': return `https://chatgpt.com/?q=${placeholder}`;
    case 'claude': return `https://claude.ai/new?q=${placeholder}`;
    case 'perplexity': return `https://www.perplexity.ai/search?q=${placeholder}`;
    case 'google': return `https://www.google.com/search?q=${placeholder}`;
    case 'yandex': return `https://yandex.com/search?text=${placeholder}`;
    // A static URL template cannot JSON-escape arbitrary quotes in Alice's
    // alice_deeplink. This small client-side bridge performs the encoding.
    case 'alice': return `https://doompile.space${searchGatewayPath}#engine=alice&q=${placeholder}`;
    default: return `https://doompile.space${searchGatewayPath}#q=${placeholder}`;
  }
}

export function providerQueryUrl(provider: SearchProvider, query: string, origin = 'https://doompile.space'): string {
  const url = new URL(providerSearchTemplate(provider, encodeURIComponent(query)));
  return provider === 'giga' || provider === 'alice' ? new URL(url.pathname + url.hash, origin).href : url.href;
}

export function aliceQueryUrl(query: string): string {
  return `https://alice.yandex.ru/?new_chat=1&alice_deeplink=${encodeURIComponent(JSON.stringify({ text: query }))}`;
}

export function nativeProviderForm(provider: SearchProvider): { action: string; parameter: string } | null {
  if (provider === 'giga' || provider === 'alice') return null;
  const url = new URL(providerSearchTemplate(provider));
  return { action: url.origin + url.pathname, parameter: provider === 'yandex' ? 'text' : 'q' };
}

export function detectSearchBrowser(agent: string): SearchBrowser | null {
  if (/YaBrowser\//i.test(agent)) return 'yandex';
  if (/Firefox\/|FxiOS\//i.test(agent)) return 'firefox';
  if (/Chrome\/|Chromium\/|CriOS\//i.test(agent) && !/Edg\/|OPR\//i.test(agent)) return 'chrome';
  if (/Safari\//i.test(agent) && !/Chrome\/|Chromium\/|CriOS\/|Edg\/|OPR\//i.test(agent)) return 'safari';
  return null;
}

export function detectSearchPlatform(agent: string, touchPoints = 0): SearchPlatform {
  if (/iPhone|iPad|iPod/i.test(agent) || /Macintosh/i.test(agent) && touchPoints > 1) return 'ios';
  if (/Android/i.test(agent)) return 'android';
  if (/Macintosh|Mac OS X/i.test(agent)) return 'mac';
  if (/Windows/i.test(agent)) return 'windows';
  if (/Linux/i.test(agent)) return 'linux';
  return 'unknown';
}

function httpsUrl(value: string | undefined, hosts?: string[]): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || hosts && !hosts.includes(url.hostname)) return null;
    return url.href;
  } catch { return null; }
}

export function searchInstallConfig(env: Record<string, string | undefined>): SearchInstallConfig {
  return {
    chromeStoreUrl: httpsUrl(env.DOOMPILE_SEARCH_CHROME_STORE_URL, ['chromewebstore.google.com']),
    firefoxInstallUrl: httpsUrl(env.DOOMPILE_SEARCH_FIREFOX_INSTALL_URL),
    trustedSafariDownload: false,
  };
}
