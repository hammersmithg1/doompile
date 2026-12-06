export const providers = Object.freeze({
  system: 'Поиск Safari', chatgpt: 'ChatGPT', claude: 'Claude',
  perplexity: 'Perplexity', google: 'Google', yandex: 'Яндекс',
  alice: 'Алиса', giga: 'ГигаЧат',
});

export function normalizeProvider(value) {
  return Object.hasOwn(providers, value) ? value : 'system';
}

export function searchQuery(source, matchers) {
  if (typeof source !== 'string' || source.length > 100000) return null;
  const rule = matchers.find(rule => new RegExp(rule.condition.regexFilter).test(source));
  if (!rule) return null;
  try {
    const url = new URL(source);
    const key = url.hostname === 'search.yahoo.com' ? 'p'
      : /^(?:www\.)?(?:yandex\.|ya\.ru)/.test(url.hostname) ? 'text' : 'q';
    const query = url.searchParams.get(key);
    return query?.trim() ? query : null;
  } catch { return null; }
}

export function isSearchAction(action, matchers) {
  try {
    const url = new URL(action);
    url.search = ''; url.hash = '';
    return ['q', 'p', 'text'].some(key => searchQuery(`${url.href}?${key}=probe`, matchers) !== null);
  } catch { return false; }
}

export function destinationURL(provider, query) {
  const encoded = encodeURIComponent(query);
  switch (normalizeProvider(provider)) {
    case 'chatgpt': return `https://chatgpt.com/?q=${encoded}`;
    case 'claude': return `https://claude.ai/new?q=${encoded}`;
    case 'perplexity': return `https://www.perplexity.ai/search?q=${encoded}`;
    case 'google': return `https://www.google.com/search?q=${encoded}`;
    case 'yandex': return `https://yandex.com/search?text=${encoded}`;
    case 'alice': return `https://alice.yandex.ru/?new_chat=1&alice_deeplink=${encodeURIComponent(JSON.stringify({ text: query }))}`;
    case 'giga': return `https://giga.chat/#doompile-search=${encoded}`;
    default: return null;
  }
}

export function sourceProvider(source) {
  try {
    const host = new URL(source).hostname.replace(/^www\./, '');
    if (['google.com', 'google.ru', 'google.co.uk', 'google.de', 'google.fr', 'google.com.tr', 'google.kz'].includes(host)) return 'google';
    if (['yandex.com', 'yandex.ru', 'ya.ru'].includes(host)) return 'yandex';
  } catch { /* Invalid sources do not identify a provider. */ }
  return null;
}

export function isAddressQuery(query) {
  if (typeof query !== 'string' || /\s/.test(query) || !query) return false;
  try {
    const explicitScheme = /^https?:\/\//i.test(query);
    const url = new URL(explicitScheme ? query : `https://${query}`);
    if (!/^https?:$/.test(url.protocol) || !url.hostname) return false;
    return explicitScheme || url.hostname === 'localhost' || url.hostname.startsWith('[')
      || /^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/i.test(url.hostname);
  } catch { return false; }
}

export function shouldKeepOriginal({ provider, source, query, referrer, navigationType, intent }) {
  let hasWebReferrer = false;
  try { hasWebReferrer = /^https?:$/.test(new URL(referrer).protocol); } catch { /* No referrer. */ }
  return normalizeProvider(provider) === 'system' || sourceProvider(source) === provider
    || query === null || isAddressQuery(query) || hasWebReferrer
    || navigationType === 'reload' || navigationType === 'back_forward' || Boolean(intent);
}

export function redirectRules(matchers, routeURL) {
  return matchers.map(rule => ({
    ...rule,
    action: { type: 'redirect', redirect: { regexSubstitution: `${routeURL}#source=\\1` } },
  }));
}

export function allowRule(id, url) {
  // Fragments are not sent over HTTP and Safari can omit them from DNR matching.
  const networkURL = url.split('#')[0];
  return {
    id, priority: 10000, action: { type: 'allow' },
    condition: {
      regexFilter: `^${networkURL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:#.*)?$`,
      isUrlFilterCaseSensitive: true, resourceTypes: ['main_frame'],
    },
  };
}

export const INTENT_TTL = 15000;
export const ALLOW_TTL = 10000;
export const MAX_RECENT = 128;

export function freshEntries(entries, now, lifetime) {
  return entries.filter(entry => Number.isFinite(entry.at) && entry.at <= now && now - entry.at < lifetime)
    .slice(-MAX_RECENT);
}

export function sameNavigation(left, right) {
  try {
    const a = new URL(left), b = new URL(right);
    a.hash = ''; b.hash = '';
    return a.href === b.href;
  } catch { return false; }
}
