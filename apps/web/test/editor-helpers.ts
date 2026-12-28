import { expect, type Page } from '@playwright/test';
import designTokens from '../../../packages/design/tokens.json';

// Sample the commit that mounts the frame, even when WebKit starts in one tick.
export async function observeOpening(page: Page) {
  await page.evaluate(() => {
    delete document.body.dataset.opening;
    const observer = new MutationObserver(() => {
      const frame = document.querySelector('iframe[title="Редактор заметки"]');
      if (!frame) return;
      observer.disconnect();
      const text = document.querySelector('[data-testid="opening-text"]');
      const layer = text?.closest('[aria-hidden="true"]');
      if (layer && getComputedStyle(layer).pointerEvents === "none" && !text?.querySelector("[contenteditable]"))
        document.body.dataset.opening = text?.textContent ?? "";
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

export async function expectSettledMobilePage(page: Page, name: 'notes' | 'files' | 'daily' | 'tasks' | 'profile') {
  const panes = page.locator('[data-testid^="mobile-page-"]:visible');
  const active = page.getByTestId(`mobile-page-${name}`);
  await expect(panes).toHaveCount(1);
  await expect(active).toBeInViewport({ ratio: 1 });
  await expect.poll(() => active.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return Math.max(Math.abs(rect.left), Math.abs(rect.right - window.innerWidth));
  })).toBeLessThan(1);
  const inactive = page.locator(`[data-testid^="mobile-page-"]:not([data-testid="mobile-page-${name}"])`);
  for (const pane of await inactive.all()) {
    await expect(pane).toBeHidden();
    await expect(pane).toHaveAttribute('aria-hidden', 'true');
    await expect(pane).toHaveAttribute('inert', '');
  }
}

export const editorFrame = (page: Page) => page.frameLocator('iframe[title="Редактор заметки"]:visible');
export const noteEditor = (page: Page) => editorFrame(page).getByRole('textbox', { name: 'Текст заметки' });
export async function editFirstLine(page: Page, title: string) {
  const editor = noteEditor(page);
  await editor.focus();
  // A heading inherits contenteditable from its parent; WebKit's fill() can
  // refocus that parent after selecting the child. Replace the visible range.
  await editor.locator('h1').first().evaluate(node => {
    const range = document.createRange(); range.selectNodeContents(node);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await page.keyboard.insertText(title);
  await expect(editor.locator('h1').first()).toHaveText(title);
}
export async function selectText(page: Page, text: string) {
  await noteEditor(page).evaluate((root, text) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent!.indexOf(text);
      if (start < 0) continue;
      const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + text.length);
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      (root as HTMLElement).focus();
      document.dispatchEvent(new Event('selectionchange'));
      return;
    }
    throw new Error(`Text not found: ${text}`);
  }, text);
}

export async function enterParagraph(page: Page) {
  const editor = noteEditor(page);
  await editor.press('Enter');
  // iOS WebKit reconciles Return through a native DOM edit before it updates
  // the document selection. Type only once the actual caret reaches the new block.
  await expect.poll(() => editor.evaluate(() => {
    const node = window.getSelection()?.focusNode;
    const element = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node as Element | null;
    const block = element?.closest('p,h1,h2,h3,pre');
    return { tag: block?.tagName, empty: block?.textContent === '' };
  })).toEqual({ tag: 'P', empty: true });
}

/** Open a note action through the shared overflow menu on every surface. */
async function requestNoteAction(page: Page, action: 'note-history' | 'delete-note') {
  const target = page.getByTestId(action);
  if (!(await target.isVisible())) await page.getByTestId('note-more').click();
  await target.click();
}

export async function requestNoteDeletion(page: Page) {
  await requestNoteAction(page, 'delete-note');
  await expect(page.getByTestId('confirm-delete-note')).toHaveAccessibleName('В корзину');
  await expect(page.getByTestId('cancel-delete-note')).toBeVisible();
  await expect(page.getByTestId('undo-delete')).toHaveCount(0);
}

export async function noteAction(page: Page, action: 'note-history' | 'delete-note') {
  if (action === 'note-history') return requestNoteAction(page, action);
  await requestNoteDeletion(page);
  await page.getByTestId('confirm-delete-note').click();
  await expect(page.getByTestId('confirm-delete-note')).toHaveCount(0);
  await expect(page.getByTestId('undo-delete')).toHaveCount(0);
}

/** Restore through the real profile. Return with the profile still open. */
export async function restoreFromTrash(page: Page, title?: string) {
  const id = (value: string) => page.getByTestId(value);
  await expect(id('undo-delete')).toHaveCount(0);
  if (await id('search-close').isVisible()) await id('search-close').click();
  if (await id('nav-search').isVisible()) {
    // Hold until the profile actually opens. A fixed delay can release the
    // pointer before a busy WebKit page has even handled the down event.
    await id('nav-search').hover();
    await page.mouse.down();
    try {
      await expect(id('mobile-page-profile')).toBeVisible();
    } finally {
      await page.mouse.up();
    }
    await expectSettledMobilePage(page, 'profile');
    await expect(id('search-close')).toBeHidden();
  } else {
    if (!await id('nav-profile').isVisible() && await id('desktop-toggle-sidebar').isVisible())
      await id('desktop-toggle-sidebar').click();
    await id('nav-profile').click();
  }
  await id('trash').click();
  const restore = title
    ? page.getByRole('button', { name: 'Восстановить ' + title, exact: true })
    : page.getByTestId(/^restore-trash-/);
  await expect(restore).toHaveCount(1);
  await restore.click();
  await expect(restore).toHaveCount(0);
  await expect(id('trash')).toBeVisible();
}
export async function openNotes(page: Page) {
  await page.getByTestId('nav-notes').click();
  await expect(page.getByTestId('create-note')).toBeVisible();
}

/** Match the host and every mounted editor before recording a themed state. */
export async function expectAppTheme(page: Page, theme: 'light' | 'dark') {
  const hex = designTokens.colors.background[theme === 'dark' ? 1 : 0].slice(1);
  const rgb = `rgb(${[0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16)).join(', ')})`;
  await expect(page.getByTestId('doompile-app')).toHaveCSS('background-color', rgb);
  for (let index = 0; index < await page.locator('iframe').count(); index++) {
    await expect(page.frameLocator('iframe').nth(index).locator('html')).toHaveAttribute('data-theme', theme);
  }
}
export async function setAppTheme(page: Page, theme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: theme });
  await expectAppTheme(page, theme);
}

/** The phone uses the editing bar. A desktop uses the document's own undo stack. */
export async function editorHistory(page: Page, action: "undo" | "redo") {
  const frame = editorFrame(page);
  if (await frame.locator("html").getAttribute("data-desktop") === "true") {
    await expect(frame.locator("#editor-toolbar")).toBeHidden();
    await noteEditor(page).press(action === "undo" ? "ControlOrMeta+z" : "ControlOrMeta+Shift+z");
  } else {
    await frame.locator('[data-editor-action="' + action + '"]').click();
  }
}
