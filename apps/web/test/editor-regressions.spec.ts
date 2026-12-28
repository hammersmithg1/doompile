import { test, expect, type Locator, type Page } from '@playwright/test';
import type { JSONContent } from '@tiptap/core';
import { editorDocument } from '../../../packages/editor/src/document';
import { backSwipeEdge } from '../../../packages/app/src/navigation';
import { dailyNoteId } from '../../../packages/app/src/daily';
import { setBrowserDate } from './browser-date';
import { editorFrame, noteEditor } from './editor-helpers';
import { isolated } from './isolated';

const today = '2030-05-15';
const startedAt = today + 'T11:00:00Z';
const taskId = 'c4ea3675-93f5-49e1-8568-1a2e8c1f3a90';
const id = '683d96a3-639a-43e4-8159-5b13f7a048c5';
const file = '4c77445b-8899-441d-b6a4-0983ca866819';
const p = (text = ''): JSONContent => ({ type: 'paragraph', ...(text ? { content: [{ type: 'text', text }] } : {}) });
const meeting = (...content: JSONContent[]): JSONContent => ({
  type: 'meeting', attrs: { id, title: 'План', startedAt }, content,
});
const photo = { type: 'photo', attrs: { photoId: file, caption: 'Снимок' } };
const frames = (page: Page) => page.evaluate(() => new Promise<void>(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

// The rendered markup deliberately omits task and message IDs. Check the
// actual host payload as well as the geometry of the rendered blocks.
async function mount(page: Page, content: JSONContent[], daily = false) {
  const doc = { type: 'doc', attrs: { editorVersion: 2, ...(daily ? { dailyDate: today } : {}) }, content };
  const bridge = `<script>window.latestDoc=null;window.ReactNativeWebView={postMessage(value){
    const m=JSON.parse(value);
    if(m.type==='change') window.latestDoc=m.content;
  }}</script>`;
  await page.setContent(editorDocument(doc, false).replace('<head>', '<head>' + bridge));
  await expect(page.locator('.tiptap')).toBeEditable();
  await frames(page);
}
const model = (page: Page): Promise<JSONContent> => page.evaluate(() => {
  const w = window as unknown as { latestDoc?: JSONContent; __DOOMPILE_DOCUMENT__: JSONContent };
  return w.latestDoc ?? w.__DOOMPILE_DOCUMENT__;
});
async function beginSwipe(page: Page, grip: Locator, delta: number) {
  const rect = (await grip.boundingBox())!;
  const x = rect.x + rect.width - 4, y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + delta, y, { steps: 8 });
  await frames(page);
}

test('an iPhone edge contact leaves the caret on cancel and still accepts a block tap', async ({page}, info) => {
  test.skip(info.project.name !== 'iphone');
  await page.setContent(editorDocument({ type: 'doc', content: [p('Маяк'), p('План')] },
    false, false, false, { backSwipeEdge }));
  const line = page.locator('.tiptap p').last();
  await line.click();
  await page.keyboard.press('End');
  const grip = page.getByRole('button', { name: 'Блок: Маяк', exact: true });
  const bounds = (await grip.boundingBox())!;
  const x = backSwipeEdge / 2, y = bounds.y + bounds.height / 2;
  // Simulate UIKit taking the touch away from WebKit after pointerdown.
  await page.evaluate(() => document.addEventListener('pointerdown', event => {
    (event.target as Element).dispatchEvent(new PointerEvent('pointercancel', {
      bubbles: true, isPrimary: true, pointerId: event.pointerId, pointerType: event.pointerType,
    }));
  }, { once: true }));
  await page.touchscreen.tap(x, y);
  await expect(page.locator('#block-menu')).toBeHidden();
  await page.keyboard.insertText('!');
  await expect(line).toHaveText('План!');
  await page.touchscreen.tap(x, y);
  await expect(page.getByRole('menu', { name: 'Команды блока' })).toBeVisible();
});

test('Escape dismisses one editor layer before requesting draft collapse', async ({page}) => {
  const bridge = `<script>window.collapses=[];window.ReactNativeWebView={postMessage(value){
    const m=JSON.parse(value);
    if(m.type==='collapse-draft') window.collapses.push(m.documentToken);
  }}</script>`;
  const events = () => page.evaluate(() => (window as unknown as {collapses: string[]}).collapses);
  const doc = { type: 'doc', content: [p()] };
  await page.setContent(editorDocument(doc, false, false, false, { collapseDraft: true }, 'draft').replace('<head>', '<head>' + bridge));
  const editor = page.locator('.tiptap');
  await editor.click();
  await page.keyboard.insertText('/вст');
  await page.getByRole('menuitem', {name: 'Встреча'}).focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('#block-menu')).toBeHidden();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText('/вст');
  await page.locator('[data-editor-action=format]').click();
  await page.locator('[data-command=link]').click();
  await expect(page.locator('#link-url')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#link-form')).toBeHidden();
  await expect(page.locator('#selection-tools')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#selection-tools')).toBeHidden();
  await page.keyboard.press('Shift+Escape');
  expect(await editor.evaluate(el => [{ctrlKey: true}, {metaKey: true}].every(mod =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ...mod, bubbles: true, cancelable: true }))))).toBe(true);
  expect(await events()).toEqual([]);
  await page.keyboard.press('Escape');
  expect(await events()).toEqual(['draft']);
  await page.evaluate(() => {
    Object.assign(window, {__DOOMPILE_ACTIVE__: false});
    window.dispatchEvent(new Event('doompile-active'));
  });
  await page.keyboard.press('Escape');
  expect(await events()).toEqual(['draft']);
  await page.setContent(editorDocument(doc, false, false, false, {}, 'note').replace('<head>', '<head>' + bridge));
  await editor.press('Escape');
  expect(await events()).toEqual([]);
});

isolated('Escape from the real draft iframe leaves the text in Daily without creating a note', async ({page}) => {
  await page.goto('/doompile');
  const composer = page.getByTestId('daily-composer');
  const text = 'План прогулки\nКупить билеты';
  await expect(composer).toBeEditable({timeout: 45000});
  await composer.fill(text);
  await page.getByTestId('expand-draft').click();
  const frame = editorFrame(page);
  await noteEditor(page).focus();
  if (await frame.locator("html").getAttribute("data-desktop") === "true") {
    await noteEditor(page).locator("p").last().hover();
    await frame.getByRole("button", { name: "Добавить блок", exact: true }).click();
  } else {
    await frame.locator('[data-editor-action=insert]').click();
  }
  await expect(frame.locator('#block-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(frame.locator('#block-menu')).toBeHidden();
  await expect(noteEditor(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('expanded-draft')).toHaveCount(0);
  await expect(composer).toHaveValue(text);
  expect((await (await page.request.get('/api/v2/notes')).json()).notes).toEqual([]);
});

isolated('opening text and neighbouring block grips meet at the 600px editor breakpoint', async ({page}, info) => {
  const content = { type: 'doc', attrs: { editorVersion: 2 }, content: [p('Первая'), p('Вторая'), p('Третья')] };
  expect((await page.request.put('/api/v2/notes/' + id, {data: {baseRevision: 0,
    note: {id, title: 'Первая', content, updatedAt: new Date().toISOString(), deletedAt: null},
  }})).ok()).toBe(true);
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const start = document.querySelector('[data-testid="opening-text"]');
      const pane = document.querySelector('iframe[title="Редактор заметки"]');
      if (!start?.firstElementChild || !pane?.getBoundingClientRect().width) return;
      document.body.dataset.firstX = String(start.firstElementChild.getBoundingClientRect().left - pane.getBoundingClientRect().left);
      observer.disconnect();
    });
    observer.observe(document, {childList: true, subtree: true});
  });
  for (const width of [599, 600, 601]) {
    await page.setViewportSize({width, height: 760});
    await page.goto('/notes/' + id);
    const editor = noteEditor(page);
    await expect(editor).toBeEditable({timeout: 45000});
    await expect(editorFrame(page).locator('.block-handle')).toHaveCount(3);
    const firstX = await page.evaluate(() => Number(document.body.dataset.firstX));
    const data = await editor.evaluate(root => {
      const handles = Array.from(document.querySelectorAll<HTMLElement>('.block-handle'));
      const boxes = handles.map(el => el.getBoundingClientRect());
      const mid = boxes.map(box => box.top + box.height / 2);
      return Array.from(root.querySelectorAll('p')).map((row, i) => {
        const range = document.createRange();
        range.selectNodeContents(row);
        const line = range.getClientRects()[0];
        const box = boxes[i], x = box.x + box.width / 2;
        const top = i ? (mid[i - 1] + mid[i]) / 2 : box.top;
        const bottom = i + 1 < mid.length ? (mid[i] + mid[i + 1]) / 2 : box.bottom;
        const owns = (y: number) => document.elementFromPoint(x, y)?.closest('.block-handle') === handles[i];
        return { x: line.x, top, bottom, grip: mid[i], text: line.y + line.height / 2,
          ownsEdges: owns(Math.max(top, box.top) + 1) && owns(Math.min(bottom, box.bottom) - 1) };
      });
    });
    await info.attach('grips-' + width, {body: JSON.stringify({firstX, data}), contentType: 'application/json'});
    expect(Math.abs(firstX - data[0].x)).toBeLessThan(1);
    for (const line of data) {
      expect(Math.abs(line.grip - line.text)).toBeLessThanOrEqual(1);
      expect(line.ownsEdges).toBe(true);
    }
  }
});

test('changing only editor height measures the meeting edge when scrolling becomes necessary', async ({page}, info) => {
  await page.setViewportSize({width: 720, height: 740});
  await mount(page, [meeting(p('План работы')), p('После встречи')]);
  const measure = () => page.locator('.meeting-card').evaluate(el => {
    const box = el.getBoundingClientRect();
    const clip = el.closest<HTMLElement>('.editor-scroll')!;
    return { left: box.left, right: box.right, height: box.height,
      overflow: clip.scrollHeight > clip.clientHeight, scrollbar: clip.offsetWidth - clip.clientWidth };
  });
  const before = await measure();
  await page.screenshot({path: info.outputPath('meeting-no-overflow.png')});
  await page.setViewportSize({width: 720, height: 260});
  await frames(page);
  const after = await measure();
  await page.screenshot({path: info.outputPath('meeting-scrollable.png')});
  await info.attach('meeting-edges', {body: JSON.stringify({before, after}), contentType: 'application/json'});
  expect(before.overflow).toBe(false);
  expect(after.overflow).toBe(true);
  expect(Math.abs(before.left - after.left)).toBeLessThan(1);
  expect(Math.abs(before.right - after.right)).toBeLessThan(1);
});

for (const parent of ['doc', 'meeting', 'blockquote']) {
  test('outdenting a first-level checklist preserves its task in ' + parent, async ({page}) => {
    const attrs = { checked: true, taskId, priority: true, dueDate: today };
    const list = { type: 'taskList', content: [{ type: 'taskItem', attrs, content: [p('Задача')] }] };
    const root = parent === 'doc' ? list : parent === 'meeting' ? meeting(list) : { type: parent, content: [list] };
    await mount(page, [root, p('После списка')]);
    const row = page.locator('.tiptap li[data-checked=true]');
    const grip = page.getByRole('button', { name: 'Блок: Задача', exact: true });
    const start = (await row.boundingBox())!.x;
    if (parent === 'doc') {
      await grip.click();
      await expect(page.getByRole('menuitem', { name: 'Уменьшить отступ' })).toBeDisabled();
      await page.keyboard.press('Escape');
    }
    if (parent === 'blockquote') {
      await beginSwipe(page, grip, -34);
      await page.mouse.up();
    } else {
      await row.locator('p').click();
      await page.keyboard.press('Shift+Tab');
    }
    await frames(page);
    await expect(row).toHaveCount(1);
    expect(Math.abs((await row.boundingBox())!.x - start)).toBeLessThanOrEqual(1);
    const block = (await model(page)).content![0];
    const tasks = parent === 'doc' ? block : block.content![0];
    expect(tasks.content![0]).toMatchObject({ type: 'taskItem', attrs });
  });
}

const cards: [JSONContent, string][] = [
  [meeting(p('Повестка')), '.meeting-card'],
  [photo, '.photo-block'],
  [{ type: 'audio', attrs: { id, audioId: file, startedAt, durationMs: 12000 } }, '.audio-card'],
  [{ type: 'noteLink', attrs: { noteId: id, title: 'Материалы', startedAt } }, '.meeting-link'],
];
for (const [node, selector] of cards) {
  test('preview, commit and reopening have the same indentation for ' + node.type, async ({page}, info) => {
    await mount(page, [node, p('После карточки')]);
    const card = page.locator(selector);
    const x = async () => (await card.boundingBox())!.x;
    const step = await page.locator('.editor-stage').evaluate(el => parseFloat(getComputedStyle(el).getPropertyValue('--indent-step')));
    const start = await x();
    await beginSwipe(page, page.locator('.block-handle[data-pos="0"]'), 44);
    const preview = await x();
    await page.mouse.up();
    await expect(card).toHaveAttribute('data-indent', '1');
    expect(Math.abs(preview - start - step)).toBeLessThanOrEqual(1);
    expect(Math.abs(await x() - preview)).toBeLessThanOrEqual(1);
    const saved = await model(page);
    expect(saved.content![0].attrs?.indent).toBe(1);
    await mount(page, saved.content!);
    expect(Math.abs(await x() - preview)).toBeLessThanOrEqual(1);
    if (node.type === 'meeting') await page.screenshot({path: info.outputPath('meeting-indented.png')});
    await beginSwipe(page, page.locator('.block-handle[data-pos="0"]'), -34);
    await page.mouse.up();
    await expect(card).not.toHaveAttribute('data-indent');
    expect(Math.abs(await x() - start)).toBeLessThanOrEqual(1);
  });
}

test('a quoted paragraph can swipe back from one step of indent', async ({page}) => {
  await mount(page, [{ type: 'blockquote', attrs: { indent: 1 }, content: [p('Цитата')] }, p('Текст')]);
  const target = (await page.locator('.tiptap > p').first().boundingBox())!.x;
  const quote = page.locator('.tiptap > blockquote');
  await beginSwipe(page, page.getByRole('button', { name: 'Блок: Цитата', exact: true }), -34);
  const preview = (await quote.boundingBox())!.x;
  await page.mouse.up();
  await expect(quote).not.toHaveAttribute('data-indent');
  expect(Math.abs(preview - target)).toBeLessThanOrEqual(1);
  expect(Math.abs((await quote.boundingBox())!.x - target)).toBeLessThanOrEqual(1);
});

for (const kind of ['message', 'photo']) {
  test('the toolbar adds a meeting beside a protected ' + kind + ' without replacing it', async ({page}, info) => {
    const source = kind === 'message' ? p('/голос') : photo;
    const attrs = { ...source.attrs, captureId: id, capturedAt: startedAt };
    await mount(page, [{ ...source, attrs }, p('Следующая строка')], true);
    if (kind === 'message') {
      await page.locator('.inbox-message').click({ position: { x: 150, y: 12 } });
      await frames(page);
      await expect(page.locator('#block-menu')).toBeHidden();
    } else {
      await page.locator('.block-handle[data-pos="0"]').click();
      await page.keyboard.press('Escape');
      await expect(page.locator('.photo-block')).toHaveClass(/ProseMirror-selectednode/);
    }
    const button = page.locator('[data-editor-action=meeting]');
    if (info.project.use.hasTouch) await button.tap();
    else await button.click();
    await expect(page.locator('.meeting-card')).toHaveCount(1);
    const blocks = (await model(page)).content!;
    expect(blocks.map(n => n.type)).toEqual([source.type, 'meeting', 'paragraph']);
    expect(blocks[0]).toMatchObject({ ...source, attrs });
    expect(blocks[2]).toMatchObject(p('Следующая строка'));
  });
}

test('the first Daily reveal uses document coordinates before the embedded view grows', async ({page}) => {
  // WKWebView starts one line high. Keep that real viewport until the bridge
  // has requested space, just as a native host can do before its next layout.
  await page.setViewportSize({width: 318, height: 44});
  const html = editorDocument({ type: 'doc', content: [p()] }, false, false, false, {
    embedded: true, trackCaret: true,
  }, 'growing');
  const bridge = `<script>window.reveals=[];window.ReactNativeWebView={postMessage(value){
    const m=JSON.parse(value);
    if(m.type==='caret' && m.reveal) window.reveals.push(m);
  }}</script>`;
  await page.setContent(html.replace('<head>', '<head>' + bridge));
  const root = page.locator('.tiptap');
  const firstReveal = () => page.evaluate(() => (window as unknown as {
    reveals: {top: number; bottom: number; menuBottom?: number}[];
  }).reveals[0]);
  const clear = () => page.evaluate(() => { (window as unknown as {reveals: unknown[]}).reveals.length = 0; });
  await root.click();
  await frames(page);
  await clear();
  await page.keyboard.insertText('/');
  await expect(page.locator('#block-menu')).toBeVisible();
  await expect.poll(firstReveal).toBeTruthy();
  const opening = await firstReveal();
  expect(opening.menuBottom! - opening.bottom).toBeGreaterThanOrEqual(4 * 44);

  await page.keyboard.press('Escape');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText('Сегодня довести одну');
  await expect(root).toHaveText('Сегодня довести одну');
  await frames(page);
  await clear();
  await page.keyboard.insertText(' хорошую идею до конца.');
  await expect(root).toHaveText('Сегодня довести одну хорошую идею до конца.');
  await expect.poll(firstReveal).toBeTruthy();
  const wrapped = await firstReveal();
  const line = await root.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el.querySelector('p')!);
    const lines = [...range.getClientRects()];
    return { count: lines.length, bottom: lines.at(-1)!.bottom - el.getBoundingClientRect().top };
  });
  expect(line.count).toBeGreaterThan(1);
  expect(Math.abs(wrapped.bottom - line.bottom)).toBeLessThan(2);
  await page.setViewportSize({width: 318, height: 100});
  await frames(page);
  await expect(root).toBeFocused();
  expect(Math.abs(await root.evaluate(() => getSelection()!.getRangeAt(0).getBoundingClientRect().bottom) - wrapped.bottom)).toBeLessThan(2);
});

test('a short embedded editor asks for command space and ignores a stale viewport', async ({page}) => {
  const html = editorDocument({ type: 'doc', content: [p()] }, false, false, false, {
    embedded: true, trackCaret: true,
  }, 'current');
  const bridge = `<script>window.messages=[];window.ReactNativeWebView={postMessage(value){
    window.messages.push(JSON.parse(value));
  }}</script>`;
  await page.setContent(html.replace('<head>', '<head>' + bridge));
  const root = page.locator('.tiptap');
  const menu = page.locator('#block-menu');
  const reports = () => page.evaluate(() => (window as unknown as {messages: {
    type: string; documentToken: string; height?: number; top?: number; menuBottom?: number;
    focused?: boolean; reveal?: boolean;
  }[]}).messages);
  await expect.poll(async () => (await reports()).find(m => m.type === 'height')?.height).toBe(44);
  const centers = async () => root.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el.querySelector('p')!);
    const line = range.getClientRects()[0] ?? el.querySelector('p')!.getBoundingClientRect();
    const grip = document.querySelector('.block-handle')!.getBoundingClientRect();
    const middle = el.getBoundingClientRect().height / 2;
    return [line.y + line.height / 2 - middle, grip.y + grip.height / 2 - middle];
  });
  await expect(page.locator('.block-handle')).toHaveCount(1);
  for (const delta of await centers()) expect(Math.abs(delta)).toBeLessThanOrEqual(2);
  await root.click();
  await page.evaluate(() => window.postMessage({
    type: 'editor-viewport', documentToken: 'current', viewport: { top: 0, height: 82 },
  }, '*'));
  await frames(page);
  await page.keyboard.insertText('/');
  await expect(menu).toBeVisible();
  for (const delta of await centers()) expect(Math.abs(delta)).toBeLessThanOrEqual(2);
  await expect.poll(async () => (await reports()).some(m => m.type === 'caret' && m.documentToken === 'current' &&
    m.focused && m.reveal && m.menuBottom! - m.top! >= 4 * 44)).toBe(true);
  const bounds = (await menu.boundingBox())!;
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(82);
  await page.evaluate(() => {
    window.postMessage({ type: 'editor-viewport', documentToken: 'stale', viewport: null }, '*');
    window.dispatchEvent(new MessageEvent('message', {
      source: null, data: { type: 'editor-viewport', documentToken: 'current', viewport: null },
    }));
  });
  await frames(page);
  expect(await menu.boundingBox()).toEqual(bounds);
  const viewport = (height: number) => page.evaluate(height => window.postMessage({
    type: 'editor-viewport', documentToken: 'current', viewport: { top: 0, height },
  }, '*'), height);
  await viewport(300);
  await expect.poll(async () => (await menu.boundingBox())!.height).toBeGreaterThanOrEqual(4 * 44);
  await page.getByRole('menuitem', {name: 'Текст', exact: true}).focus();
  await frames(page);
  expect((await reports()).filter(m => m.type === 'caret').at(-1)?.focused).toBe(true);
  await page.keyboard.press('ArrowUp');
  const last = page.getByRole('menuitem', {name: 'Разделитель'});
  const checkLast = async () => {
    await expect(last).toBeFocused();
    await expect(last).toHaveAttribute('data-selected', 'true');
    const overflow = await last.evaluate(el => {
      const item = el.getBoundingClientRect(), clip = el.parentElement!.getBoundingClientRect();
      return Math.max(clip.top - item.top, item.bottom - clip.bottom);
    });
    expect(overflow).toBeLessThanOrEqual(1);
  };
  await checkLast();
  // Focus changes schedule a second placement. Repeating the same clip
  // and then shrinking it must both keep the selected command visible.
  for (const height of [300, 176, 300]) {
    await viewport(height);
    await frames(page);
    const box = (await menu.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(height);
    if (height === 300) expect(box.height).toBeGreaterThanOrEqual(4 * 44);
    await checkLast();
  }
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(root).toBeFocused();
  await page.evaluate(() => {
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
  });
  await expect.poll(async () => (await reports()).filter(m => m.type === 'caret').at(-1)?.focused).toBe(false);
});

isolated('the embedded slash menu stays inside the visible part of a long Daily feed', async ({page}, info) => {
  await setBrowserDate(page, new Date(today + 'T11:00:00'));
  await page.setViewportSize(info.project.use.hasTouch ? { width: 390, height: 610 } : { width: 1280, height: 700 });
  const day = dailyNoteId(today);
  const indices = [0, 18, 59];
  const content = { type: 'doc', attrs: { editorVersion: 2, dailyDate: today },
    content: Array.from({ length: 60 }, (_, i) => p(indices.includes(i) ? '' : 'Строка ' + (i + 1))) };
  expect((await page.request.put('/api/v2/notes/' + day, { data: { baseRevision: 0,
    note: { id: day, title: '', preview: '', content, revision: 0, createdAt: startedAt, updatedAt: startedAt, deletedAt: null },
  } })).ok()).toBe(true);
  await page.goto('/doompile');
  await expect(page.getByTestId('daily-composer')).toBeEditable({timeout: 45000});
  const feed = page.getByTestId('daily-scroll');
  const frame = page.frameLocator('iframe[title="Заметка дня"][data-note-id="' + day + '"]:visible');
  const rows = frame.locator('.tiptap > p');
  await expect(rows).toHaveCount(60, {timeout: 30000});
  const menu = frame.locator('#block-menu');
  const days = page.locator('[data-testid^="daily-day-"]');
  const count = await days.count();
  for (const index of indices) {
    const row = rows.nth(index);
    await row.click();
    await expect(frame.locator('.tiptap')).toBeFocused();
    await frames(page);
    const line = (await row.boundingBox())!, host = (await feed.boundingBox())!;
    const point = index ? host.y + host.height - 24 - line.height : host.y + 24;
    await feed.evaluate((el, dy) => { el.scrollTop += dy; }, line.y - point);
    await frames(page);
    await page.keyboard.insertText('/');
    await expect(row).toHaveText('/');
    await expect(menu).toBeVisible();
    await expect.poll(async () => {
      const clip = (await feed.boundingBox())!, box = (await menu.boundingBox())!;
      const list = (await menu.locator('#block-options').boundingBox())!;
      const options = menu.locator('[role=menuitem]');
      const first = (await options.first().boundingBox())!, fourth = (await options.nth(3).boundingBox())!;
      return box.y >= clip.y - 1 && box.y + box.height <= clip.y + clip.height + 1 &&
        first.y >= list.y - 1 && fourth.y + fourth.height <= list.y + list.height + 1;
    }).toBe(true);
    await page.screenshot({path: info.outputPath('daily-menu-' + index + '.png')});
    if (index !== indices.at(-1)) {
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
      await expect(row).toHaveText('/');
    }
  }
  await page.keyboard.insertText('вст');
  const command = menu.getByRole('menuitem', {name: 'Встреча'});
  if (info.project.use.hasTouch) await command.tap();
  else await command.click();
  await expect(menu).toBeHidden();
  await expect(frame.locator('.tiptap > .meeting-card')).toHaveCount(1);
  await expect(frame.locator('.tiptap > p:nth-child(59) + .meeting-card')).toHaveCount(1);
  await expect(days).toHaveCount(count);
});
