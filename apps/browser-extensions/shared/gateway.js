(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  const url = new URL(location.href);
  if (url.origin !== 'https://doompile.space' || url.pathname !== '/giga_defaultsearch_demo/search' || window.top !== window) return;
  const fragment = new URLSearchParams(url.hash.slice(1));
  const engine = url.searchParams.get('engine') ?? fragment.get('engine');
  if (engine && engine !== 'giga') return;
  const query = url.searchParams.get('q') ?? fragment.get('q');
  if (!query?.trim()) return;
  // Usually DNR already routed before this document was requested. This handles
  // the first-install race, and explicitly configured fragment-only search URLs.
  void api.runtime.sendMessage({ type: 'routeSearch', query }).then(result => {
    if (result?.url) location.replace(result.url);
  }).catch(() => {});
})();
