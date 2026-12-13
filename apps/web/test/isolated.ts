import { test as base, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import type { Note } from "../../../packages/app/src/model";

/** This login route exists only on the disposable loopback test proxy.
 * Make each test independent of its position, viewport and earlier failures. */
export const isolated = base.extend({
  page: async ({ page }, use, info) => {
    const response = await page.request.post("/api/auth/development?fixture=" + randomUUID());
    expect(response.ok()).toBe(true);
    const notes = async (): Promise<Note[]> => (await (await page.request.get("/api/v2/notes")).json()).notes;
    expect(await notes()).toEqual([]);
    try {
      await use(page);
    } finally {
      if (info.status !== info.expectedStatus) {
        await page.screenshot({path: info.outputPath("before-cleanup-failure.png")}).catch(() => {});
      }
      await page.goto("about:blank");
      for (const note of await notes()) {
        if (note.deletedAt) continue;
        const now = new Date().toISOString();
        const response = await page.request.put("/api/v2/notes/" + note.id, {
          data: { baseRevision: note.revision, note: { ...note, deletedAt: now, updatedAt: now } },
        });
        expect(response.ok()).toBe(true);
      }
    }
  },
});
