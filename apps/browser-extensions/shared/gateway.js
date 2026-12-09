(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  let generation = 0;
  const route = () => {
    const current = ++generation;
    const url = new URL(location.href);
    if (url.origin !== 'https://doompile.space' || url.pathname !== '/giga_defaultsearch_demo/search' || window.top !== window) return;
    const fragment = new URLSearchParams(url.hash.slice(1));
    const engine = url.searchParams.get('engine') ?? fragment.get('engine');
    const query = url.searchParams.get('q') ?? fragment.get('q');
    if (engine && engine !== 'giga' || !query?.trim()) return;
    void api.runtime.sendMessage({ type: 'routeSearch', query }).then(result => {
      if (current === generation && result?.url) location.replace(result.url);
    }).catch(() => {});
  };
  window.addEventListener('hashchange', route);
  route();
})();
