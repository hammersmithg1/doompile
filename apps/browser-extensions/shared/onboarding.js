(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  if (location.origin !== 'https://doompile.space'
    || !/^\/giga_defaultsearch_demo\/?$/.test(location.pathname) || window.top !== window) return;
  // This announces installation only. A website cannot inspect or confirm the
  // browser's selected default search provider from this signal.
  const announce = () => {
    document.documentElement.dataset.doompileAgenticSearch = api.runtime.getManifest().version;
    document.dispatchEvent(new CustomEvent('doompile-agentic-search-ready'));
  };
  if (document.documentElement) announce();
  else document.addEventListener('DOMContentLoaded', announce, { once: true });
})();
