(() => {
  'use strict';
  const api = globalThis.browser ?? globalThis.chrome;
  const record = intent => { void api.runtime.sendMessage({ type: 'navigationIntent', ...intent }).catch(() => {}); };
  const onLink = event => {
    if (!event.isTrusted) return;
    if (event.type === 'auxclick' && event.button !== 1) return;
    const link = event.composedPath().find(node => node instanceof HTMLAnchorElement);
    if (link && /^https?:/.test(link.href)) record({ kind: 'link', url: link.href });
  };
  document.addEventListener('click', onLink, true);
  document.addEventListener('auxclick', onLink, true);
  document.addEventListener('submit', event => {
    if (!event.isTrusted || !(event.target instanceof HTMLFormElement)) return;
    // The background accepts only known search endpoints. Never inspect form
    // fields, including passwords or prompts on unrelated websites.
    try {
      const action = new URL(event.submitter?.hasAttribute('formaction')
        ? event.submitter.formAction : event.target.action || location.href);
      record({ kind: 'form', action: `${action.origin}${action.pathname}` });
    } catch { /* Invalid actions are handled by the browser. */ }
  }, true);
})();
