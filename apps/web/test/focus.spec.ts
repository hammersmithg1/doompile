import { test, expect } from '@playwright/test';

test('editor initialization preserves the selected title field', async ({ page, context }, info) => {
  // Tiptap schedules its initial focus after constructing the editor. Hold that
  // timer to reproduce a user choosing the title before initialization settles.
  await context.addInitScript(() => {
    if (window.parent === window) {
      // Hold local disk readiness so the loading affordance is observable even
      // on a fast machine, without delaying or changing repository behavior.
      const originalOpen = indexedDB.open.bind(indexedDB);
      const pending: (() => void)[] = [];
      indexedDB.open = (name, version) => {
        const request = originalOpen(name, version);
        let success: typeof request.onsuccess;
        Object.defineProperty(request, 'onsuccess', { get: () => success, set: value => { success = value; } });
        request.addEventListener('success', event => pending.push(() => success?.call(request, event)));
        return request;
      };
      Object.assign(window, {
        deferredStorageReads: () => pending.length,
        releaseStorageReads: () => {
          indexedDB.open = originalOpen;
          for (const callback of pending.splice(0)) callback();
        },
      });
      return;
    }
    const originalSetTimeout = window.setTimeout.bind(window);
    const originalClearTimeout = window.clearTimeout.bind(window);
    const pending = new Map<number, () => void>();
    let nextId = -1;
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (delay !== undefined && Number(delay) !== 0) return originalSetTimeout(handler, delay, ...args);
      const id = nextId--;
      pending.set(id, () => typeof handler === 'function' ? handler(...args) : window.eval(handler));
      return id;
    }) as typeof window.setTimeout;
    window.clearTimeout = id => { if (typeof id !== 'number' || !pending.delete(id)) originalClearTimeout(id); };
    Object.assign(window, {
      deferredEditorTimers: () => pending.size,
      releaseEditorTimers: () => {
        window.setTimeout = originalSetTimeout;
        window.clearTimeout = originalClearTimeout;
        const callbacks = [...pending.values()];
        pending.clear();
        for (const callback of callbacks) callback();
      },
    });
  });
  await page.request.post('/api/auth/development');
  await page.goto('/doompile');
  await expect(page.getByTestId('doompile-app')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { deferredStorageReads: () => number }).deferredStorageReads())).toBeGreaterThan(0);
  await expect(page.getByText('Загружаем заметки…', { exact: true })).toBeVisible();
  await expect(page.getByTestId('create-note')).toBeDisabled();
  const capture = async (name: string) => {
    const path = info.outputPath(`${name}.png`);
    await page.screenshot({ path });
    await info.attach(name, { path, contentType: 'image/png' });
  };
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await capture(`loading-${theme}`);
  }
  await page.evaluate(() => (window as unknown as { releaseStorageReads: () => void }).releaseStorageReads());
  await expect(page.getByTestId('create-note')).toBeEnabled();
  await expect(page.getByTestId('notes-list')).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await capture(`ready-${theme}`);
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByTestId('create-note').click();
  const title = page.getByTestId('note-title');
  const body = page.frameLocator('iframe[title="Редактор заметки"]').getByRole('textbox', { name: 'Текст заметки' });
  await expect(body).toBeVisible();
  const frame = page.frames().find(value => value.parentFrame() !== null)!;
  await expect.poll(() => frame.evaluate(() => (window as unknown as { deferredEditorTimers: () => number }).deferredEditorTimers())).toBeGreaterThan(0);
  const text = `Выбранный заголовок ${info.project.name}`;
  try {
    await title.fill(text);
    await expect(title).toBeFocused();
    await frame.evaluate(async () => {
      (window as unknown as { releaseEditorTimers: () => void }).releaseEditorTimers();
      // Tiptap's focus command uses animation frames after its initial timer.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    await expect(title).toBeFocused();
    await title.press('End');
    await page.keyboard.insertText('!');
    await expect(title).toHaveValue(`${text}!`);
    await expect(body).toHaveText('');
    await capture('selected-title-focus-light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(body).toBeVisible();
    await title.focus();
    const darkFrame = page.frames().find(value => value.parentFrame() !== null)!;
    await expect.poll(() => darkFrame.evaluate(() => (window as unknown as { deferredEditorTimers: () => number }).deferredEditorTimers())).toBeGreaterThan(0);
    await darkFrame.evaluate(async () => {
      (window as unknown as { releaseEditorTimers: () => void }).releaseEditorTimers();
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    await expect(title).toBeFocused();
    await capture('selected-title-focus-dark');
  } finally {
    await page.getByTestId('delete-note').click();
  }
});
