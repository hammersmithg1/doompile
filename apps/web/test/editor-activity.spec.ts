import { test, expect } from '@playwright/test';
import { build } from 'esbuild';

// Keep the real repository, Workspace binding, React host and editor. Only the
// shell is replaced so this regression does not depend on a particular tab UI.
let harness: string;
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { Workspace } from './packages/app/src/Workspace';
        import { NotesRepository } from './packages/app/src/repository';
        import { checkpoint } from './packages/app/src/history';
        import { RichEditor } from './apps/web/components/editor';
        const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
        const now = new Date().toISOString();
        let raw = JSON.stringify({version: 3, pending: [], history: [], notes: ids.map((id, i) => ({
          id, title: '', content: {type: 'doc', attrs: {editorVersion: 2}, content: [{type: 'paragraph', content: [{type: 'text', text: i ? 'Beta' : 'Alpha'}]}]},
          preview: '', createdAt: now, updatedAt: now, revision: 0, deletedAt: null
        }))});
        const initialNotes = JSON.parse(raw).notes;
        const repository = new NotesRepository({getItem: async () => raw, setItem: async (_, value) => {raw = value;}}, 'retained-editors');
        window.editorHarness = {
          notes: () => repository.getSnapshot().notes,
          restoreFirst: () => repository.restoreVersion(ids[0], checkpoint(initialNotes[0])),
        };
        createRoot(document.getElementById('root')).render(<Workspace repository={repository} initialNoteId={ids[0]} renderEditor={props => <RichEditor key={props.note.id} {...props} />} />);
      `,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    jsx: 'automatic',
    alias: { 'react-native': 'react-native-web' },
    define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
    plugins: [{
      name: 'retained-editor-shell',
      setup(plugin) {
        plugin.onResolve({ filter: /^\.\/DoompileApp$/ }, () => ({ path: 'shell', namespace: 'retained-editor-shell' }));
        plugin.onLoad({ filter: /.*/, namespace: 'retained-editor-shell' }, () => ({
          loader: 'tsx', resolveDir: process.cwd(), contents: `
            import React, {useState} from 'react';
            export function DoompileApp(props) {
              const [active, setActive] = useState('00000000-0000-4000-8000-000000000001');
              const notes = [...props.notes].sort((a, b) => a.id.localeCompare(b.id));
              return <><nav>{notes.map((note, i) => <button key={note.id} onClick={() => {setActive(note.id); props.onSelect(note.id);}}>Note {i + 1}</button>)}<input aria-label="Outside input" /></nav>
                {notes.map(note => <section key={note.id} style={{display: active === note.id ? 'block' : 'none', height: 500}}>
                  {props.renderEditor({noteId: note.id, dark: false, autoFocus: false, desktop: true, active: active === note.id})}
                </section>)}</>;
            }
          `,
        }));
      },
    }],
  });
  harness = result.outputFiles[0].text;
});

test('retained editors write to their own notes and preserve selection and undo', async ({ page }) => {
  await page.route('https://editor.test/**', route => route.fulfill(route.request().url().endsWith('harness.js')
    ? { contentType: 'text/javascript', body: harness }
    : { contentType: 'text/html', body: '<style>iframe{border:0;width:100%;height:100%}</style><div id="root"></div><script src="/harness.js"></script>' }));
  await page.goto('https://editor.test/');
  const firstId = '00000000-0000-4000-8000-000000000001';
  const secondId = '00000000-0000-4000-8000-000000000002';
  const firstFrame = page.locator(`iframe[data-note-id="${firstId}"]`);
  const secondFrame = page.locator(`iframe[data-note-id="${secondId}"]`);
  const first = firstFrame.contentFrame().getByRole('textbox', { name: 'Текст заметки' });
  const second = secondFrame.contentFrame().getByRole('textbox', { name: 'Текст заметки', includeHidden: true });
  await expect(first).toHaveText('Alpha');
  await expect(second).toHaveText('Beta');
  const originalDocument = await firstFrame.getAttribute('srcdoc');
  await first.click();
  await first.press('End');
  await page.keyboard.insertText(' one');
  await expect(first).toHaveText('Alpha one');
  await page.getByRole('button', { name: 'Note 2' }).click();
  await expect(firstFrame).toHaveAttribute('aria-hidden', 'true');
  await expect(firstFrame.contentFrame().locator('html')).toHaveAttribute('data-active', 'false');
  await expect(firstFrame.contentFrame().locator('.tiptap')).toHaveAttribute('contenteditable', 'false');
  await second.click();
  await second.press('End');
  await page.keyboard.insertText(' two');
  await expect(second).toHaveText('Beta two');
  await expect.poll(() => page.evaluate(() => (window as unknown as {
    editorHarness: { notes: () => Array<{ id: string; content: unknown }> };
  }).editorHarness.notes().map(note => ({ id: note.id, content: JSON.stringify(note.content) })).sort((a, b) => a.id.localeCompare(b.id)))).toEqual([
    { id: firstId, content: expect.stringContaining('Alpha one') },
    { id: secondId, content: expect.stringContaining('Beta two') },
  ]);
  await page.getByRole('button', { name: 'Note 1' }).click();
  await expect(firstFrame).toHaveAttribute('srcdoc', originalDocument!);
  await first.focus();
  // Start a separate history group to distinguish this edit from the one that
  // must have survived while another document was active.
  await page.waitForTimeout(600);
  await page.keyboard.insertText('!');
  await expect(first).toHaveText('Alpha one!');
  // A pending background activity message must only blur its own document.
  const outside = page.getByRole('textbox', { name: 'Outside input' });
  await outside.fill('Keep focus here');
  await firstFrame.evaluate(element => (element as HTMLIFrameElement).contentWindow!.postMessage({ type: 'editor-activity', active: false }, '*'));
  await expect(outside).toBeFocused();
  await page.getByRole('button', { name: 'Note 2' }).click();
  await second.focus();
  await second.press('Control+z');
  await expect(second).toHaveText('Beta');
  await page.getByRole('button', { name: 'Note 1' }).click();
  await first.focus();
  await first.press('Control+z');
  await expect(first).toHaveText('Alpha one');
});

test('restoring the initial document replaces local edits in a retained editor', async ({ page }, info) => {
  await page.route('https://editor.test/**', route => route.fulfill(route.request().url().endsWith('harness.js')
    ? { contentType: 'text/javascript', body: harness }
    : { contentType: 'text/html', body: '<style>iframe{border:0;width:100%;height:100%}</style><div id="root"></div><script src="/harness.js"></script>' }));
  await page.goto('https://editor.test/');
  const frame = page.locator('iframe[data-note-id="00000000-0000-4000-8000-000000000001"]');
  const editor = frame.contentFrame().getByRole('textbox', { name: 'Текст заметки' });
  await expect(editor).toHaveText('Alpha');
  const initialHTML = await frame.getAttribute('srcdoc');
  await editor.click();
  await editor.press('End');
  await page.keyboard.insertText(' changed');
  await expect(editor).toHaveText('Alpha changed');
  await expect(frame).toHaveAttribute('srcdoc', initialHTML!);
  await page.evaluate(() => (window as unknown as { editorHarness: { restoreFirst: () => void } }).editorHarness.restoreFirst());
  await expect.poll(() => page.evaluate(() => JSON.stringify((window as unknown as { editorHarness: { notes: () => Array<{id: string; content: unknown}> } }).editorHarness.notes().find(note => note.id === '00000000-0000-4000-8000-000000000001')?.content))).not.toContain('changed');
  await expect(editor).toHaveText('Alpha');
  await expect(frame).not.toHaveAttribute('srcdoc', initialHTML!);
  const restoredHTML = await frame.getAttribute('srcdoc');
  await editor.click();
  await editor.press('End');
  await page.keyboard.insertText(' restored');
  await expect(editor).toHaveText('Alpha restored');
  await expect(frame).toHaveAttribute('srcdoc', restoredHTML!);
  await page.getByRole('button', { name: 'Note 2' }).click();
  await page.getByRole('button', { name: 'Note 1' }).click();
  await expect(editor).toHaveText('Alpha restored');
  await page.screenshot({ path: info.outputPath('restored-initial-document.png') });
});
