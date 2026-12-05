import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { test, expect } from '@playwright/test';

const handoff = await readFile(new URL('../Resources/handoff.js', import.meta.url), 'utf8');
const storageKey = 'doompile.gigaSearch.pending.v1';
const reactBundle = (await build({
  stdin: { contents: `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    window.sent = [];
    function Form() {
      const [text, setText] = useState('');
      return React.createElement('form', { onSubmit: event => {
        event.preventDefault();
        window.sent.push(text);
        setText('');
        history.replaceState(null, '', '/sessions/new');
      } }, React.createElement('textarea', {
        id: 'chat-input-textarea', value: text,
        onChange: event => setText(event.target.value),
      }), React.createElement('button', {
        type: 'submit', 'data-da_name': 'InputSubmitButton', disabled: !text,
      }, 'Отправить'));
    }
    createRoot(document.getElementById('root')).render(React.createElement(Form));
  `, resolveDir: fileURLToPath(new URL('../../../../', import.meta.url)) },
  bundle: true, write: false, platform: 'browser', minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
})).outputFiles[0].text;
const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"></head><body>
<script>
window.sent = [];
window.clicks = 0;
window.mount = ({delay = 0, enableAfter = 0, initial = '', accept = true, authOnSubmit = false, hidden = false, hiddenButton = false} = {}) => setTimeout(() => {
  const form = document.createElement('form');
  form.innerHTML = '<textarea id="chat-input-textarea" aria-label="Сообщение"></textarea><button type="submit" data-da_name="InputSubmitButton" disabled>Отправить</button>';
  const field = form.querySelector('textarea');
  const button = form.querySelector('button');
  form.hidden = hidden;
  button.hidden = hiddenButton;
  field.value = initial;
  // Model React's value tracker: assigning through the element's own setter
  // changes its tracked value; the native prototype setter bypasses it.
  const native = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  let tracked = initial;
  Object.defineProperty(field, 'value', {
    configurable: true,
    get() { return native.get.call(this); },
    set(value) { tracked = value; native.set.call(this, value); },
  });
  field.addEventListener('input', () => {
    if (native.get.call(field) === tracked) return;
    tracked = native.get.call(field);
    setTimeout(() => { window.rendered = tracked; button.disabled = false; }, enableAfter);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    window.clicks++;
    if (authOnSubmit) {
      const dialog = document.createElement('section');
      dialog.setAttribute('role', 'dialog');
      dialog.textContent = 'Войдите в ГигаЧат';
      document.body.append(dialog);
      return;
    }
    if (!accept) return;
    window.sent.push({ query: window.rendered, value: field.value });
    sessionStorage.setItem('test.sent', JSON.stringify(window.sent));
    field.value = '';
    button.disabled = true;
    history.replaceState(null, '', '/sessions/new');
  });
  document.body.append(form);
}, delay);
</script></body></html>`;

test.beforeEach(async ({ page }) => {
  await page.route('https://giga.chat/**', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.addInitScript({ content: handoff });
});

const open = (page, query) => page.goto(`https://giga.chat/#doompile-search=${encodeURIComponent(query)}`);
const mount = (page, options) => page.evaluate(options => window.mount(options), options);
const sent = page => page.evaluate(() => window.sent);

test('the real React controlled form accepts the native setter and input event', async ({ page }) => {
  await page.route('https://giga.chat/react-fixture.js', route => route.fulfill({ contentType: 'application/javascript', body: reactBundle }));
  await page.route('https://giga.chat/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/react-fixture.js"></script>' }));
  await open(page, 'React 19 + ГигаЧат');
  await expect.poll(() => sent(page)).toEqual(['React 19 + ГигаЧат']);
  expect(await page.evaluate(key => sessionStorage.getItem(key), storageKey)).toBeNull();
});

test('delayed SPA form receives the exact Unicode query once after React renders', async ({ page }) => {
  const query = '  Привет + 100% & кофе?\nещё 😀  ';
  await open(page, query);
  await expect(page).toHaveURL('https://giga.chat/');
  await mount(page, { delay: 150, enableAfter: 150 });
  await expect.poll(() => sent(page)).toEqual([{ query, value: query }]);
  await page.waitForTimeout(300);
  expect(await sent(page)).toHaveLength(1);
  expect(await page.evaluate(key => sessionStorage.getItem(key), storageKey)).toBeNull();
  await page.reload();
  await mount(page);
  await page.waitForTimeout(250);
  expect(await sent(page)).toEqual([]);
});

test('provider plus encoding decodes once without splitting escaped ampersands', async ({ page }) => {
  await page.goto('https://giga.chat/#doompile-search=coffee+%2B+%26+%2520');
  await mount(page);
  await expect.poll(() => sent(page)).toEqual([{ query: 'coffee + & %20', value: 'coffee + & %20' }]);
});

test('a later search in the same document is accepted without replaying the first', async ({ page }) => {
  await open(page, 'первый');
  await mount(page);
  await expect.poll(() => sent(page)).toHaveLength(1);
  await page.evaluate(() => { history.replaceState(null, '', '/'); location.hash = 'doompile-search=second+query'; });
  await expect.poll(() => sent(page)).toEqual([
    { query: 'первый', value: 'первый' },
    { query: 'second query', value: 'second query' },
  ]);
});

test('pending query survives same-tab authentication navigation', async ({ page }) => {
  await open(page, 'после входа');
  await page.goto('https://giga.chat/oidc-result');
  await mount(page);
  await page.waitForTimeout(150);
  expect(await sent(page)).toEqual([]);
  await page.goto('https://giga.chat/');
  await mount(page);
  await expect.poll(() => sent(page)).toEqual([{ query: 'после входа', value: 'после входа' }]);
});

test('login-on-submit preserves the query and reload requires an explicit retry', async ({ page }) => {
  await open(page, 'сохранить при входе');
  await mount(page, { authOnSubmit: true });
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.clicks)).toBe(1);
  const pending = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), storageKey);
  expect(pending.query).toBe('сохранить при входе');
  expect(pending.phase).toBe('attempted');
  await page.reload();
  await mount(page);
  await expect(page.getByRole('status')).toContainText('Передача запроса не подтверждена');
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => window.clicks)).toBe(0);
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect.poll(() => sent(page)).toEqual([{ query: 'сохранить при входе', value: 'сохранить при входе' }]);
  expect(await page.evaluate(key => sessionStorage.getItem(key), storageKey)).toBeNull();
});

test('an ambiguous click is never repeated automatically in the current document', async ({ page }) => {
  await open(page, 'одна попытка');
  await mount(page, { accept: false });
  await expect.poll(() => page.evaluate(() => window.clicks)).toBe(1);
  await page.waitForTimeout(350);
  expect(await page.evaluate(() => window.clicks)).toBe(1);
  expect(await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).phase, storageKey)).toBe('attempted');
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  await expect(page.getByRole('status')).toContainText('Передача запроса не подтверждена');
  expect(await page.evaluate(() => window.clicks)).toBe(1);
});

test('authentication returning to a previous session never consumes an unconfirmed query', async ({ page }) => {
  await open(page, 'не потерять');
  await mount(page, { authOnSubmit: true });
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.goto('https://giga.chat/sessions/previous');
  await expect(page.getByRole('status')).toContainText('Передача запроса не подтверждена');
  expect(await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).query, storageKey)).toBe('не потерять');
  // Even a restored /sessions/new URL is not acceptance without a click in this document.
  await page.goto('https://giga.chat/sessions/new');
  await expect(page.getByRole('status')).toContainText('Передача запроса не подтверждена');
  expect(await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).phase, storageKey)).toBe('attempted');
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
});

for (const path of ['/sessions/previous', '/sessions/new']) {
  test(`retry after authentication at ${path} starts a fresh home-page search`, async ({ page }) => {
    let oldSubmissions = 0;
    await page.exposeFunction('reportOldSubmission', () => { oldSubmissions++; });
    await open(page, 'после авторизации');
    await mount(page, { authOnSubmit: true });
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.goto(`https://giga.chat${path}`);
    await mount(page);
    await page.locator('form').evaluate(form => {
      form.addEventListener('submit', () => window.reportOldSubmission());
    });
    await expect(page.getByRole('status')).toContainText('Передача запроса не подтверждена');
    await page.getByRole('button', { name: 'Повторить', exact: true }).click();
    await expect(page).toHaveURL('https://giga.chat/');
    expect(await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).phase, storageKey)).toBe('ready');
    await mount(page);
    await expect.poll(() => sent(page)).toEqual([{ query: 'после авторизации', value: 'после авторизации' }]);
    expect(oldSubmissions).toBe(0);
    expect(await page.evaluate(key => sessionStorage.getItem(key), storageKey)).toBeNull();
    await page.waitForTimeout(150);
    expect(await sent(page)).toHaveLength(1);
  });
}

test('hidden stale forms and hidden submit buttons are never used', async ({ page }) => {
  await open(page, 'видимая форма');
  await mount(page, { hidden: true });
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => window.clicks)).toBe(0);
  await mount(page, { hiddenButton: true });
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => window.clicks)).toBe(0);
  await page.locator('form').last().locator('button').evaluate(button => { button.hidden = false; });
  await expect.poll(() => sent(page)).toEqual([{ query: 'видимая форма', value: 'видимая форма' }]);
  await expect(page.locator('form').first().locator('textarea')).toHaveValue('');
});

test('back/forward cache restoration resumes only an unconsumed transfer', async ({ page }) => {
  await open(page, 'после возврата');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await mount(page);
  await page.waitForTimeout(150);
  expect(await sent(page)).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await expect.poll(() => sent(page)).toEqual([{ query: 'после возврата', value: 'после возврата' }]);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await page.waitForTimeout(150);
  expect(await sent(page)).toHaveLength(1);
});

test('an existing draft is preserved and retry works after clearing it', async ({ page }) => {
  await open(page, 'новый поиск');
  await mount(page, { initial: 'мой черновик' });
  await expect(page.locator('[data-doompile-search-status]')).toBeVisible();
  await expect(page.locator('textarea')).toHaveValue('мой черновик');
  expect(await sent(page)).toEqual([]);
  await page.locator('textarea').fill('');
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect.poll(() => sent(page)).toEqual([{ query: 'новый поиск', value: 'новый поиск' }]);
});

test('a user edit after insertion cancels pending automatic submission', async ({ page }) => {
  await open(page, 'из поиска');
  await mount(page, { enableAfter: 500 });
  await expect(page.locator('textarea')).toHaveValue('из поиска');
  await page.locator('textarea').fill('пишу сам');
  await page.waitForTimeout(650);
  await expect(page.locator('textarea')).toHaveValue('пишу сам');
  expect(await sent(page)).toEqual([]);
  expect(await page.evaluate(key => sessionStorage.getItem(key), storageKey)).toBeNull();
});

test('malformed marker drops previous pending text without submission', async ({ page }) => {
  await open(page, 'старое');
  await page.goto('https://giga.chat/#doompile-search=%E0%A4%A');
  await mount(page);
  await page.waitForTimeout(250);
  await expect(page.locator('textarea')).toHaveValue('');
  expect(await sent(page)).toEqual([]);
  expect(await page.evaluate(key => sessionStorage.getItem(key), storageKey)).toBeNull();
});

test('stale saved text and unmarked q parameters never submit', async ({ page }) => {
  await page.goto('https://giga.chat/');
  await page.evaluate(key => sessionStorage.setItem(key, JSON.stringify({ query: 'expired', createdAt: Date.now() - 16 * 60 * 1000 })), storageKey);
  await page.goto('https://giga.chat/?q=ordinary-link');
  await mount(page);
  await page.waitForTimeout(250);
  await expect(page.locator('textarea')).toHaveValue('');
  expect(await sent(page)).toEqual([]);
  expect(await page.evaluate(key => sessionStorage.getItem(key), storageKey)).toBeNull();
});

test('timeout exposes cancel and cancellation prevents retry after reload', async ({ page }) => {
  test.setTimeout(30000);
  await open(page, 'ожидание входа');
  await expect(page.getByRole('status')).toContainText('Войдите в ГигаЧат', { timeout: 25000 });
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  await expect(page.locator('[data-doompile-search-status]')).toHaveCount(0);
  await page.reload();
  await mount(page);
  await page.waitForTimeout(250);
  expect(await sent(page)).toEqual([]);
});
