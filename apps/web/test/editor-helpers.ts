import { expect, type Page } from '@playwright/test';

export const editorFrame = (page: Page) => page.frameLocator('iframe[title="Редактор заметки"]');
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
export async function noteAction(page: Page, action: 'note-history' | 'delete-note') {
  const target = page.getByTestId(action);
  if (!(await target.isVisible())) await page.getByTestId('note-more').click();
  await target.click();
}
export async function openNotes(page: Page) {
  await page.getByTestId('nav-notes').click();
  await expect(page.getByTestId('create-note')).toBeVisible();
}
