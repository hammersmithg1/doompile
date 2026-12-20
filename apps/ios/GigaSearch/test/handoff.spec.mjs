import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { test, expect } from '@playwright/test';

const handoff = await readFile(new URL('../Resources/handoff.js', import.meta.url), 'utf8');
const storageKey = 'doompile.gigaSearch.pending.v1';
const holdKey = 'doompile.gigaSearch.hold.v1';
const heldTransfer = page => page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), holdKey);
const reactBundle = (await build({
  stdin: { contents: `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    window.sent = [];
    function Form() {
      const [text, setText] = useState('');
      return React.createElement('form', { onSubmit: event => {
        event.preventDefault();
        setText('');
        history.replaceState(null, '', '/sessions/new');
        setTimeout(() => {
          window.sent.push(text);
          history.replaceState(null, '', '/sessions/react-server-session_A');
        }, 150);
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
const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
<script>
window.sent = [];
window.clicks = 0;
window.queued = [];
window.afterServerAck = null;
window.mount = ({delay = 0, enableAfter = 0, initial = '', accept = true, authOnSubmit = false, hidden = false, hiddenButton = false,
  optimistic = true, acknowledge = true, ackAfter = 150, serverSessionId = 'server-issued-session_A', rollbackTo = null} = {}) => setTimeout(() => {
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
    const submission = { query: window.rendered, value: field.value };
    window.queued.push(submission);
    field.value = '';
    button.disabled = true;
    // Mirror GigaChat's optimistic route before a separate server response.
    // sent records server-accepted turns, not optimistic local UI state.
    if (optimistic) history.replaceState(null, '', '/sessions/new');
    if (rollbackTo !== null || acknowledge) setTimeout(() => {
      if (rollbackTo !== null) {
        history.replaceState(null, '', rollbackTo);
      } else {
        window.sent.push(submission);
        sessionStorage.setItem('test.sent', JSON.stringify(window.sent));
        history.replaceState(null, '', '/sessions/' + encodeURIComponent(serverSessionId));
        window.afterServerAck?.();
      }
    }, ackAfter);
  });
  document.body.append(form);
}, delay);
</script></body></html>`;

test.beforeEach(async ({ page }, testInfo) => {
  if (testInfo.title.startsWith('background ')) return;
  await page.route('https://giga.chat/**', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.addInitScript({ content: handoff });
});

const open = (page, query) => page.goto(`https://giga.chat/#doompile-search=${encodeURIComponent(query)}`);
const mount = (page, options) => page.evaluate(options => window.mount(options), options);
const sent = page => page.evaluate(() => window.sent);
const pendingTransfer = page => page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), storageKey);

async function captureBannerThemes(page, testInfo, state, message) {
  // This is the actual injected resource on a routed fixture host. It reviews
  // banner rendering and copy; genuine GigaChat and Safari chrome need native
  // captures separately. The viewport meta above keeps iOS at 320 CSS pixels.
  await page.setViewportSize({ width: 320, height: 720 });
  const banner = page.getByRole('complementary', { name: 'Поиск в ГигаЧат', exact: true });
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(banner.getByRole('status')).toHaveText(message);
    for (const label of ['Повторить', 'Отменить']) {
      await expect(banner.getByRole('button', { name: label, exact: true })).toBeVisible();
      await expect(banner.getByRole('button', { name: label, exact: true })).toBeEnabled();
    }
    await expect.poll(() => banner.evaluate(element => {
      const rgb = getComputedStyle(element).backgroundColor.match(/[\d.]+/g)?.slice(0, 3).map(Number);
      return rgb ? Math.round(rgb.reduce((sum, channel) => sum + channel, 0) / 3) : -1;
    })).toBeGreaterThanOrEqual(theme === 'dark' ? 0 : 210);
    if (theme === 'dark') {
      await expect.poll(() => banner.evaluate(element => {
        const rgb = getComputedStyle(element).backgroundColor.match(/[\d.]+/g)?.slice(0, 3).map(Number);
        return rgb ? Math.round(rgb.reduce((sum, channel) => sum + channel, 0) / 3) : 255;
      })).toBeLessThan(100);
    }
    const geometry = await banner.evaluate(element => {
      const colorContext = document.createElement('canvas').getContext('2d');
      const luminance = color => {
        // Resolve CSS system colors through the browser's own paint pipeline.
        colorContext.clearRect(0, 0, 1, 1);
        colorContext.fillStyle = color;
        colorContext.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...colorContext.getImageData(0, 0, 1, 1).data].slice(0, 3).map(channel => {
          const value = channel / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return r * 0.2126 + g * 0.7152 + b * 0.0722;
      };
      const bounds = node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return { x, y, width, height };
      };
      return {
        surface: 'actual handoff.js on routed browser fixture; no Safari chrome or genuine Giga DOM',
        viewport: { width: innerWidth, height: innerHeight },
        banner: bounds(element), text: bounds(element.querySelector('[role="status"]')),
        scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
        background: getComputedStyle(element).backgroundColor,
        buttons: [...element.querySelectorAll('button')].map(button => {
          const style = getComputedStyle(button);
          const foreground = luminance(style.color);
          const background = luminance(style.backgroundColor);
          return {
            text: button.textContent, ...bounds(button), color: style.color, background: style.backgroundColor,
            contrast: (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05),
          };
        }),
      };
    });
    expect(geometry.viewport.width).toBe(320);
    expect(geometry.banner.x).toBeGreaterThanOrEqual(0);
    expect(geometry.banner.y).toBeGreaterThanOrEqual(0);
    expect(geometry.banner.x + geometry.banner.width).toBeLessThanOrEqual(320);
    expect(geometry.banner.y + geometry.banner.height).toBeLessThanOrEqual(720);
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth);
    for (const button of geometry.buttons) {
      expect(button.contrast, `${state}/${theme}/${button.text} text contrast`).toBeGreaterThanOrEqual(4.5);
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(button.x).toBeGreaterThanOrEqual(geometry.banner.x);
      expect(button.x + button.width).toBeLessThanOrEqual(geometry.banner.x + geometry.banner.width);
    }
    await testInfo.attach(`${state}-${theme}-320-geometry`, {
      body: JSON.stringify(geometry, null, 2), contentType: 'application/json',
    });
    await page.screenshot({ path: testInfo.outputPath(`${state}-${theme}-320-viewport.png`) });
    await banner.screenshot({ path: testInfo.outputPath(`${state}-${theme}-320-aside.png`) });
  }
}

test('the real React controlled form accepts the native setter and input event', async ({ page }) => {
  await page.route('https://giga.chat/react-fixture.js', route => route.fulfill({ contentType: 'application/javascript', body: reactBundle }));
  await page.route('https://giga.chat/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/react-fixture.js"></script>' }));
  await open(page, 'React 19 + ГигаЧат');
  await expect.poll(() => sent(page)).toEqual(['React 19 + ГигаЧат']);
  await expect.poll(() => pendingTransfer(page)).toBeNull();
});

test('delayed SPA form receives the exact Unicode query once after React renders', async ({ page }) => {
  const query = '  Привет + 100% & кофе?\nещё 😀  ';
  await open(page, query);
  await expect(page).toHaveURL('https://giga.chat/');
  await mount(page, { delay: 150, enableAfter: 150 });
  await expect.poll(() => sent(page)).toEqual([{ query, value: query }]);
  await page.waitForTimeout(300);
  expect(await sent(page)).toHaveLength(1);
  await expect.poll(() => pendingTransfer(page)).toBeNull();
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

test('only an asynchronous server acknowledgement consumes the optimistic turn', async ({ page }) => {
  await open(page, 'дождаться сервера');
  await mount(page, { ackAfter: 700, serverSessionId: 'opaque_session-A' });
  await expect(page).toHaveURL('https://giga.chat/sessions/new');
  await expect(page.locator('textarea')).toHaveValue('');
  expect((await pendingTransfer(page)).phase).toBe('attempted');
  expect(await sent(page)).toEqual([]);
  await expect(page).toHaveURL('https://giga.chat/sessions/opaque_session-A');
  await expect.poll(() => pendingTransfer(page)).toBeNull();
  expect(await sent(page)).toEqual([{ query: 'дождаться сервера', value: 'дождаться сервера' }]);
  expect(await page.evaluate(() => window.clicks)).toBe(1);
});

test('an optimistic new-only turn survives reload without automatic replay', async ({ page }) => {
  await open(page, 'без подтверждения');
  await mount(page, { acknowledge: false });
  await expect(page).toHaveURL('https://giga.chat/sessions/new');
  await page.waitForTimeout(250);
  expect((await pendingTransfer(page)).phase).toBe('attempted');
  expect(await sent(page)).toEqual([]);
  expect(await page.evaluate(() => window.clicks)).toBe(1);
  await page.reload();
  await mount(page);
  await expect(page.getByRole('status')).toContainText('Передача запроса не подтверждена');
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => window.clicks)).toBe(0);
  expect((await pendingTransfer(page)).query).toBe('без подтверждения');
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
});

for (const rollbackTo of ['/', '/oidc-result']) {
  test(`preflight rollback to ${rollbackTo} invalidates the previous queued observation`, async ({ page }) => {
    await open(page, 'ошибка до принятия');
    await mount(page, { ackAfter: 350, rollbackTo });
    await expect(page).toHaveURL('https://giga.chat/sessions/new');
    await expect(page).toHaveURL(`https://giga.chat${rollbackTo}`);
    await page.waitForTimeout(200);
    expect(await sent(page)).toEqual([]);
    expect((await pendingTransfer(page)).phase).toBe('attempted');
    // Later unrelated navigation cannot reuse the failed click's observation.
    await page.evaluate(() => history.replaceState(null, '', '/sessions/new'));
    await page.waitForTimeout(150);
    await page.evaluate(() => history.replaceState(null, '', '/sessions/previous'));
    await page.waitForTimeout(150);
    expect((await pendingTransfer(page)).query).toBe('ошибка до принятия');
    expect(await page.evaluate(() => window.clicks)).toBe(1);
    await page.reload();
    await expect(page.getByRole('status')).toContainText('Передача запроса не подтверждена');
    await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  });
}

test('a session route without an observed optimistic turn remains uncertain', async ({ page }) => {
  await open(page, 'не угадывать по адресу');
  await mount(page, { optimistic: false });
  await expect(page).toHaveURL('https://giga.chat/sessions/server-issued-session_A');
  await page.waitForTimeout(200);
  expect((await pendingTransfer(page)).phase).toBe('attempted');
  await page.reload();
  await expect(page.getByRole('status')).toContainText('Передача запроса не подтверждена');
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
});

test('a new marker discards the previous queued observation', async ({ page }) => {
  await open(page, 'первый без ответа');
  await mount(page, { acknowledge: false });
  await expect(page).toHaveURL('https://giga.chat/sessions/new');
  await page.evaluate(() => { location.hash = 'doompile-search=next-query'; });
  await expect.poll(async () => (await pendingTransfer(page))?.query).toBe('next-query');
  await page.evaluate(() => history.replaceState(null, '', '/sessions/stale-ack'));
  await page.waitForTimeout(200);
  expect((await pendingTransfer(page)).phase).toBe('ready');
  await page.goto('https://giga.chat/');
  await mount(page);
  await expect.poll(() => sent(page)).toEqual([{ query: 'next-query', value: 'next-query' }]);
  await expect.poll(() => pendingTransfer(page)).toBeNull();
});

test('late form readiness still gives server acknowledgement its own wait', async ({ page }) => {
  test.setTimeout(30000);
  await open(page, 'поздняя готовность формы');
  await mount(page, { delay: 17000, ackAfter: 4500 });
  await expect(page).toHaveURL('https://giga.chat/sessions/new', { timeout: 21000 });
  expect((await pendingTransfer(page)).phase).toBe('attempted');
  await expect(page).toHaveURL('https://giga.chat/sessions/server-issued-session_A', { timeout: 6000 });
  await expect.poll(() => pendingTransfer(page)).toBeNull();
  await expect(page.getByRole('status')).toHaveCount(0);
  expect(await page.evaluate(() => window.clicks)).toBe(1);
});

for (const recovery of ['passive watch', 'explicit retry']) {
  test(`a server acknowledgement after pause completes via ${recovery} without a duplicate`, async ({ page }) => {
    test.setTimeout(30000);
    await open(page, 'медленный сервер');
    await mount(page, { ackAfter: 21300 });
    await expect(page.getByRole('status')).toContainText('Передача запроса не подтверждена', { timeout: 25000 });
    if (recovery === 'explicit retry') await page.evaluate(() => {
      // Click in the same response task: exercise Retry's late-ack guard before
      // the passive 100ms watcher could remove the now-unneeded banner.
      window.afterServerAck = () => document.querySelector('[data-doompile-search-status] button').click();
    });
    await expect(page).toHaveURL('https://giga.chat/sessions/server-issued-session_A');
    await expect.poll(() => pendingTransfer(page)).toBeNull();
    await expect(page).toHaveURL('https://giga.chat/sessions/server-issued-session_A');
    await expect(page.getByRole('status')).toHaveCount(0);
    expect(await page.evaluate(() => window.clicks)).toBe(1);
    expect(await sent(page)).toHaveLength(1);
  });
}

test('rollback during paused acknowledgement cannot consume an unrelated later session', async ({ page }) => {
  test.setTimeout(30000);
  await open(page, 'пауза и ошибка сервера');
  await mount(page, { acknowledge: false });
  await expect(page).toHaveURL('https://giga.chat/sessions/new');
  await expect(page.getByRole('status')).toContainText('Передача запроса не подтверждена', { timeout: 25000 });
  await page.evaluate(() => history.replaceState(null, '', '/'));
  await page.waitForTimeout(150);
  await page.evaluate(() => history.replaceState(null, '', '/sessions/new'));
  await page.waitForTimeout(150);
  await page.evaluate(() => history.replaceState(null, '', '/sessions/previous'));
  await page.waitForTimeout(150);
  expect((await pendingTransfer(page)).phase).toBe('attempted');
  await expect(page.getByRole('status')).toBeVisible();
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect(page).toHaveURL('https://giga.chat/');
  expect((await pendingTransfer(page)).phase).toBe('ready');
  await mount(page);
  await expect.poll(() => sent(page)).toEqual([{ query: 'пауза и ошибка сервера', value: 'пауза и ошибка сервера' }]);
  await expect.poll(() => pendingTransfer(page)).toBeNull();
});

test('trusted navigation to an old session cannot act as the current acknowledgement', async ({ page }) => {
  await open(page, 'переход к старому чату');
  await mount(page, { acknowledge: false });
  await expect(page).toHaveURL('https://giga.chat/sessions/new');
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.href = '/sessions/previous';
    link.textContent = 'Предыдущий чат';
    link.addEventListener('click', event => { event.preventDefault(); history.replaceState(null, '', link.href); });
    document.body.append(link);
  });
  await page.getByRole('link', { name: 'Предыдущий чат', exact: true }).click();
  await expect(page).toHaveURL('https://giga.chat/sessions/previous');
  await page.waitForTimeout(200);
  expect((await pendingTransfer(page)).phase).toBe('attempted');
  expect(await page.evaluate(() => window.clicks)).toBe(1);
  await page.reload();
  await expect(page.getByRole('status')).toContainText('Передача запроса не подтверждена');
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
});

test('trusted history back cannot acknowledge an optimistic turn', async ({ page }) => {
  await open(page, 'возврат назад');
  await page.evaluate(() => {
    history.replaceState(null, '', '/sessions/previous');
    history.pushState(null, '', '/');
  });
  await mount(page, { acknowledge: false });
  await expect(page).toHaveURL('https://giga.chat/sessions/new');
  await page.goBack();
  await expect(page).toHaveURL('https://giga.chat/sessions/previous');
  await page.waitForTimeout(200);
  expect((await pendingTransfer(page)).phase).toBe('attempted');
  await page.reload();
  await expect(page.getByRole('status')).toContainText('Передача запроса не подтверждена');
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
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

test('login-on-submit preserves the query and reload requires an explicit retry', async ({ page }, testInfo) => {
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
  await captureBannerThemes(page, testInfo, 'uncertain',
    'Передача запроса не подтверждена. Если ответа нет, войдите в ГигаЧат и нажмите «Повторить».');
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect.poll(() => sent(page)).toEqual([{ query: 'сохранить при входе', value: 'сохранить при входе' }]);
  await expect.poll(() => pendingTransfer(page)).toBeNull();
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
    await expect.poll(() => pendingTransfer(page)).toBeNull();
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

test('an existing draft is preserved and retry works after clearing it', async ({ page }, testInfo) => {
  await open(page, 'новый поиск');
  await mount(page, { initial: 'мой черновик' });
  await expect(page.locator('[data-doompile-search-status]')).toBeVisible();
  await expect(page.locator('textarea')).toHaveValue('мой черновик');
  expect(await sent(page)).toEqual([]);
  await captureBannerThemes(page, testInfo, 'existing-draft',
    'Поле уже содержит текст. Очистите его и нажмите «Повторить».');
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

test('timeout exposes cancel and cancellation prevents retry after reload', async ({ page }, testInfo) => {
  test.setTimeout(30000);
  await open(page, 'ожидание входа');
  await expect(page.getByRole('status')).toContainText('Войдите в ГигаЧат', { timeout: 25000 });
  await captureBannerThemes(page, testInfo, 'timeout',
    'Не удалось передать запрос. Войдите в ГигаЧат и нажмите «Повторить».');
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  await expect(page.locator('[data-doompile-search-status]')).toHaveCount(0);
  await page.reload();
  await mount(page);
  await page.waitForTimeout(250);
  expect(await sent(page)).toEqual([]);
});

async function backgroundTransfer(page, { phase = 'ready', provider = 'giga', errors = 0, inject = true, attemptDelay = 0, retryDelay = 0 } = {}) {
  const state = { provider, pending: { id: 'tab-transfer-1', query: 'Запрос после OAuth + & 😀', createdAt: Date.now(), phase }, calls: [], errors };
  await page.route('https://giga.chat/**', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.exposeFunction('__gigaBackground', async message => {
    state.calls.push(message.action);
    const reply = await state.intercept?.(message);
    if (reply !== undefined) return reply;
    if (message.action === 'clear') {
      if (message.id === state.pending?.id) state.pending = null;
      return { cleared: true };
    }
    if (message.action === 'read' && Object.hasOwn(message, 'marker') && !message.marker.trim()) { state.pending = null; return { pending: null }; }
    if (state.errors-- > 0) return { error: 'temporarily-unavailable' };
    if (state.provider !== 'giga') { state.pending = null; return { pending: null }; }
    if (message.action === 'attempt') {
      if (state.pending?.id !== message.id || state.pending?.phase !== 'ready') return { pending: null };
      state.pending.phase = 'attempted';
    }
    if (message.action === 'retry') {
      if (state.pending?.id !== message.id) return { pending: null };
      state.pending.phase = 'ready';
    }
    const response = { pending: state.pending ? { ...state.pending } : null };
    const delay = message.action === 'attempt' ? attemptDelay : message.action === 'retry' ? retryDelay : 0;
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    return response;
  });
  await page.addInitScript({ content: `
    sessionStorage.removeItem(${JSON.stringify(storageKey)});
    window.browser = { runtime: { sendMessage: message => window.__gigaBackground(message) } };
    ${inject ? handoff : ''}
  ` });
  return state;
}

test('background recovery survives OAuth return with no fragment or website storage', async ({ page }) => {
  const state = await backgroundTransfer(page);
  await page.goto('https://giga.chat/oidc-result?error=sso_error');
  await page.goto('https://giga.chat/');
  await mount(page);
  await expect.poll(() => sent(page)).toEqual([{ query: 'Запрос после OAuth + & 😀', value: 'Запрос после OAuth + & 😀' }]);
  await expect.poll(() => state.pending).toBeNull();
  expect(state.calls).toEqual(['read', 'attempt', 'clear']);
  await page.reload();
  await mount(page);
  await page.waitForTimeout(200);
  expect(await sent(page)).toEqual([]);
});

test('background late permission injection sends once and duplicate injection stays idle', async ({ page }) => {
  const state = await backgroundTransfer(page, { inject: false });
  await page.goto('https://giga.chat/');
  await mount(page);
  await expect(page.locator('textarea')).toBeVisible();
  await page.addScriptTag({ content: handoff });
  await expect.poll(() => sent(page)).toHaveLength(1);
  await expect.poll(() => state.pending).toBeNull();
  await page.addScriptTag({ content: handoff });
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.clicks)).toBe(1);
});

test('background late injection preserves an existing user draft', async ({ page }) => {
  const state = await backgroundTransfer(page, { inject: false });
  await page.goto('https://giga.chat/');
  await mount(page, { initial: 'Мой собственный черновик' });
  await expect(page.locator('textarea')).toBeVisible();
  await page.addScriptTag({ content: handoff });
  await expect(page.getByRole('status')).toContainText('Поле уже содержит текст');
  await expect(page.locator('textarea')).toHaveValue('Мой собственный черновик');
  expect(await sent(page)).toEqual([]);
  expect(state.pending.phase).toBe('ready');
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  await expect.poll(() => state.pending).toBeNull();
});

test('background attempted transfer never automatically replays after reload', async ({ page }) => {
  const state = await backgroundTransfer(page, { phase: 'attempted' });
  await page.goto('https://giga.chat/');
  await mount(page);
  await expect(page.getByRole('status')).toContainText('Передача запроса не подтверждена');
  expect(await sent(page)).toEqual([]);
  expect(state.calls).toEqual(['read']);
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect.poll(() => sent(page)).toHaveLength(1);
  await expect.poll(() => state.pending).toBeNull();
  expect(state.calls).toEqual(['read', 'retry', 'attempt', 'clear']);
});

test('background pending transfer respects a changed provider', async ({ page }) => {
  const state = await backgroundTransfer(page, { provider: 'system' });
  await page.goto('https://giga.chat/');
  await mount(page);
  await expect.poll(() => state.pending).toBeNull();
  expect(await sent(page)).toEqual([]);
  await expect(page.locator('textarea')).toHaveValue('');
});

test('background transient lookup failure retains the transfer and retries safely', async ({ page }) => {
  const state = await backgroundTransfer(page, { errors: 2 });
  await page.goto('https://giga.chat/');
  await mount(page);
  await expect.poll(() => sent(page)).toHaveLength(1);
  await expect.poll(() => state.pending).toBeNull();
  expect(state.calls.filter(action => action === 'attempt')).toHaveLength(1);
});

test('background releases an unclicked claim when React replaces the form', async ({ page }) => {
  const state = await backgroundTransfer(page, { attemptDelay: 300 });
  await page.goto('https://giga.chat/');
  await mount(page);
  await expect.poll(() => state.calls.includes('attempt')).toBe(true);
  await page.evaluate(() => { document.querySelector('form').remove(); window.mount(); });
  await expect.poll(() => sent(page)).toHaveLength(1);
  await expect.poll(() => state.pending).toBeNull();
  expect(state.calls).toEqual(['read', 'attempt', 'retry', 'attempt', 'clear']);
});

test('background BFCache restore uses the current transfer instead of the old local draft', async ({ page }) => {
  const state = await backgroundTransfer(page);
  await page.goto('https://giga.chat/');
  await expect.poll(() => pendingTransfer(page)).not.toBeNull();
  state.pending = { ...state.pending, id: 'tab-transfer-2', query: 'Новый запрос после возврата' };
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await mount(page);
  await expect.poll(() => sent(page)).toEqual([{ query: 'Новый запрос после возврата', value: 'Новый запрос после возврата' }]);
  await expect.poll(() => state.pending).toBeNull();
});

test('background BFCache restore does not revive a cleared transfer', async ({ page }) => {
  const state = await backgroundTransfer(page);
  await page.goto('https://giga.chat/');
  await expect.poll(() => pendingTransfer(page)).not.toBeNull();
  state.pending = null;
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await mount(page);
  await expect.poll(() => pendingTransfer(page)).toBeNull();
  expect(await sent(page)).toEqual([]);
});

test('background cancellation wins over an in-flight manual retry', async ({ page }) => {
  const state = await backgroundTransfer(page, { phase: 'attempted', retryDelay: 300 });
  await page.goto('https://giga.chat/');
  await mount(page);
  await expect(page.getByRole('status')).toContainText('Передача запроса не подтверждена');
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  await page.waitForTimeout(400);
  expect(state.pending).toBeNull();
  expect(await sent(page)).toEqual([]);
  await expect.poll(() => heldTransfer(page)).toBeNull();
});

for (const failure of ['worker error', 'lost reply']) {
  test(`background retry after ${failure} requires a new tap even on reload`, async ({ page }) => {
    const state = await backgroundTransfer(page, { phase: 'attempted' });
    state.intercept = ({ action }) => {
      if (action !== 'retry') return;
      if (failure === 'worker error') return { error: 'handoff-unavailable' };
      state.pending.phase = 'ready';
      throw new Error('channel closed after save');
    };
    await page.goto('https://giga.chat/');
    const retry = page.getByRole('button', { name: 'Повторить', exact: true });
    await retry.click();
    await expect(page.getByRole('status')).toContainText('Не удалось подтвердить');
    expect(state.calls).toEqual(['read', 'retry']);
    expect((await pendingTransfer(page)).phase).toBe('attempted');
    state.intercept = null;
    await page.reload();
    await mount(page);
    await expect(retry).toBeVisible();
    await expect(page.locator('textarea')).toHaveValue('');
    expect(state.calls).toEqual(['read', 'retry', 'read']);
    await retry.click();
    await expect.poll(() => sent(page)).toHaveLength(1);
    await expect.poll(() => state.pending).toBeNull();
    await expect.poll(() => heldTransfer(page)).toBeNull();
    expect(state.calls).toEqual(['read', 'retry', 'read', 'retry', 'attempt', 'clear']);
  });
}

test('background failed release after a form replacement preserves the unclicked request', async ({ page }) => {
  const state = await backgroundTransfer(page);
  state.intercept = async ({ action }) => {
    if (action === 'attempt') await page.evaluate(() => { document.querySelector('form').remove(); window.mount(); });
    if (action === 'retry') return { error: 'handoff-unavailable' };
  };
  await page.goto('https://giga.chat/');
  await mount(page);
  await expect(page.getByRole('status')).toContainText('Не удалось подтвердить');
  expect(state.calls).toEqual(['read', 'attempt', 'retry']);
  expect(await page.evaluate(() => window.clicks)).toBe(0);
  state.intercept = null;
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect.poll(() => sent(page)).toHaveLength(1);
  await expect.poll(() => state.pending).toBeNull();
});

test('background cancellation survives a failed clear, reload and reinjection without retaining the query', async ({ page }) => {
  const state = await backgroundTransfer(page, { inject: false });
  state.intercept = ({ action }) => action === 'clear' ? { error: 'handoff-unavailable' } : undefined;
  await page.goto('https://giga.chat/');
  await mount(page, { initial: 'черновик' });
  await expect(page.locator('textarea')).toHaveValue('черновик');
  await page.addScriptTag({ content: handoff });
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  expect(await pendingTransfer(page)).toBeNull();
  expect(await heldTransfer(page)).toEqual({
    id: state.pending.id, cancelled: true, until: state.pending.createdAt + 900000,
  });
  await page.reload();
  await mount(page);
  await page.addScriptTag({ content: handoff });
  await expect.poll(() => state.calls.filter(action => action === 'read').length).toBe(2);
  state.intercept = null;
  await page.addScriptTag({ content: handoff });
  await expect.poll(() => state.pending).toBeNull();
  await expect.poll(() => heldTransfer(page)).toBeNull();
  await expect(page.locator('textarea')).toHaveValue('');
  expect(state.calls).not.toContain('attempt');
});

test('background cancellation before the first ID survives reload and a repeated marker', async ({ page }) => {
  const state = await backgroundTransfer(page, { errors: 4 });
  const url = 'https://giga.chat/#doompile-search=' + encodeURIComponent(state.pending.query);
  const cleared = [];
  let seeds = 0;
  state.intercept = message => {
    if (message.action === 'clear') cleared.push(message.id);
    if (Object.hasOwn(message, 'marker')) seeds++;
  };
  await page.goto(url);
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  const blocked = await heldTransfer(page);
  expect(blocked).toEqual({ id: null, cancelled: true, cancelledAt: expect.any(Number), until: expect.any(Number) });
  expect(blocked.until - blocked.cancelledAt).toBeLessThanOrEqual(900000);
  expect(await pendingTransfer(page)).toBeNull();
  expect(state.calls).toEqual(['read', 'read', 'read', 'read']);
  await page.reload();
  await mount(page);
  await page.addScriptTag({ content: handoff });
  await page.goto(url);
  await expect.poll(() => state.calls.filter(action => action === 'read').length).toBeGreaterThanOrEqual(7);
  expect(seeds).toBe(4);
  expect(cleared).toEqual([]);
  expect(state.calls).not.toContain('attempt');
  await expect(page.locator('textarea')).toHaveValue('');
  // The router creates a fresh token even for an identical new search.
  state.pending = { ...state.pending, id: 'tab-transfer-2', createdAt: await page.evaluate(() => Date.now()) };
  await page.goto('https://giga.chat/#doompile-search=%E0%A4%A');
  await page.waitForFunction(() => location.hash === '');
  expect(state.pending?.id).toBe('tab-transfer-2');
  await page.goto(url);
  await expect.poll(() => sent(page)).toHaveLength(1);
  await expect.poll(() => state.pending).toBeNull();
  expect(seeds).toBe(4);
  expect(cleared).toEqual(['tab-transfer-2']);
  await expect.poll(() => heldTransfer(page)).toBeNull();
});

test('background hung retry expires and a late reply cannot touch the next transfer', async ({ page }) => {
  await page.clock.install({ time: new Date(Date.now() + 5000) });
  const state = await backgroundTransfer(page, { phase: 'attempted' });
  state.pending.createdAt -= 880000;
  let release;
  state.intercept = ({ action }) => {
    if (action !== 'retry') return;
    const reply = { pending: { ...state.pending, phase: 'ready' } };
    return new Promise(resolve => { release = () => resolve(reply); });
  };
  await page.goto('https://giga.chat/');
  await mount(page);
  const retry = page.getByRole('button', { name: 'Повторить', exact: true });
  await retry.click();
  await expect.poll(() => !!release).toBe(true);
  await page.clock.fastForward(20000);
  await expect(retry).toHaveCount(0);
  expect(await heldTransfer(page)).toBeNull();
  expect(await pendingTransfer(page)).toBeNull();
  state.pending = { ...state.pending, id: 'tab-transfer-2', query: 'новый', createdAt: await page.evaluate(() => Date.now()) };
  await page.addScriptTag({ content: handoff });
  await expect(retry).toBeVisible();
  state.intercept = null;
  release();
  await page.clock.fastForward(1000);
  expect(state.calls).toEqual(['read', 'retry', 'read']);
  await retry.click();
  await expect.poll(() => sent(page)).toEqual([{ query: 'новый', value: 'новый' }]);
  await expect.poll(() => state.pending).toBeNull();
});

test('background failed retry expires with the original request', async ({ page }) => {
  await page.clock.install({ time: new Date(Date.now() + 5000) });
  const state = await backgroundTransfer(page, { phase: 'attempted' });
  state.pending.createdAt -= 880000;
  state.intercept = ({ action }) => action === 'retry' ? { error: 'handoff-unavailable' } : undefined;
  await page.goto('https://giga.chat/');
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Не удалось подтвердить');
  await page.clock.fastForward(20000);
  expect(await heldTransfer(page)).toBeNull();
  expect(await pendingTransfer(page)).toBeNull();
  await expect(page.getByRole('status')).toHaveCount(0);
  expect(state.calls).toEqual(['read', 'retry']);
});

test('background clear uses the extension ID only', async ({ page }) => {
  const state = await backgroundTransfer(page, { inject: false });
  const cleared = [];
  state.intercept = ({ action, id }) => { if (action === 'clear') cleared.push(id); };
  await page.goto('https://giga.chat/');
  await page.evaluate(([key, until]) => sessionStorage.setItem(key,
    JSON.stringify({ id: 'website-id', cancelled: true, until })), [holdKey, state.pending.createdAt + 900000]);
  await mount(page);
  await page.addScriptTag({ content: handoff });
  await expect.poll(() => state.pending).toBeNull();
  expect(cleared).toEqual(['tab-transfer-1']);
  await expect.poll(() => heldTransfer(page)).toBeNull();
});

test('background late clear cannot drop a fresh ID or its own expiry', async ({ page }) => {
  await page.clock.install({ time: new Date(Date.now() + 5000) });
  const state = await backgroundTransfer(page, { phase: 'attempted' });
  const first = state.pending.id;
  let release;
  state.intercept = ({ action, id }) => {
    if (action !== 'clear') return;
    if (id !== first) return { error: 'handoff-unavailable' };
    return new Promise(resolve => { release = () => resolve({ cleared: true }); });
  };
  await page.goto('https://giga.chat/');
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  await expect.poll(() => !!release).toBe(true);
  state.pending = { ...state.pending, id: 'tab-transfer-2', query: 'новый', phase: 'ready' };
  await mount(page);
  await page.addScriptTag({ content: handoff });
  await expect.poll(() => sent(page)).toEqual([{ query: 'новый', value: 'новый' }]);
  await expect.poll(async () => (await heldTransfer(page))?.id).toBe('tab-transfer-2');
  release();
  await page.clock.fastForward(1000);
  expect((await heldTransfer(page)).id).toBe('tab-transfer-2');
  await page.clock.fastForward(900000);
  expect(await heldTransfer(page)).toBeNull();
});

test('background invalid marker discards old pending instead of reviving it', async ({ page }) => {
  const state = await backgroundTransfer(page);
  await page.goto('https://giga.chat/#doompile-search=%E0%A4%A');
  await mount(page);
  await expect.poll(() => state.pending).toBeNull();
  expect(await sent(page)).toEqual([]);
  await page.reload();
  await mount(page);
  await page.waitForTimeout(100);
  expect(await sent(page)).toEqual([]);
});
