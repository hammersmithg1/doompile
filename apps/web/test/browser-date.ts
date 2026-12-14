import type { Page } from '@playwright/test';

/** Move calendar time while preserving real timers, performance.now and rAF.
 * Playwright's full clock also replaces animation scheduling, so it is not
 * suitable for captures that exercise React Native Web's live transitions.
 */
export async function setBrowserDate(page: Page, date: Date) {
  const target = date.getTime();
  if (!Number.isFinite(target)) throw new Error('The browser date must be valid');
  return page.addInitScript(({ target }) => {
    const NativeDate = Date;
    const offset = target - NativeDate.now();
    globalThis.Date = new Proxy(NativeDate, {
      construct(constructor, args, newTarget) {
        return Reflect.construct(constructor, args.length ? args : [NativeDate.now() + offset], newTarget);
      },
      apply() {
        return new NativeDate(NativeDate.now() + offset).toString();
      },
      get(constructor, key, receiver) {
        if (key === 'now') return () => NativeDate.now() + offset;
        return Reflect.get(constructor, key, receiver);
      },
    });
  }, { target });
}
