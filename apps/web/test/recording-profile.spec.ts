import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setBrowserDate } from "./browser-date";
import { expectSettledMobilePage } from "./editor-helpers";
import { isolated } from "./isolated";

isolated("Profile keeps two same-day audio failures and a dismissed import tied to their own originals", async ({
  page,
}, info) => {
  const day = "2030-05-15";
  await setBrowserDate(page, new Date(day + "T12:00:00"));
  const first = randomUUID(), second = randomUUID(), broken = randomUUID();
  const bytes = await readFile("apps/web/test/fixtures/telegram.ogg");
  await page.goto("/doompile");
  const id = (name: string) => page.getByTestId(name);
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  if ((page.viewportSize()?.width ?? 0) < 900) {
    await id("nav-search").click({ delay: 620 });
    await expectSettledMobilePage(page, "profile");
  } else await id("nav-profile").click();
  await id("settings-sync").click();
  await expect(id("sync-audio")).toContainText("Очередь пуста");

  // This checks the queue and the returned bytes, not the recorder or decoder.
  // The third journal deliberately points to a lost chunk.
  const uploads = await page.evaluateHandle(async ({ first, second, broken, day, bytes }) => {
    const { user } = await (await fetch("/api/session")).json();
    const owner = "|" + user.id;
    // WebKit can send Blob bodies past Playwright's request interception.
    // Inspect the actual PUT bodies at fetch and reject only our two files.
    const sent: Record<number, { type: string; size: number }> = {};
    const original = window.fetch;
    window.fetch = function (input, init) {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      const status = url.pathname === "/api/v2/media/" + first ? 413 :
        url.pathname === "/api/v2/media/" + second ? 503 : 0;
      if (init?.method === "PUT" && url.origin === location.origin && status) {
        if (init.body instanceof Blob) sent[status] = { type: init.body.type, size: init.body.size };
        return Promise.resolve(new Response(null, { status }));
      }
      return original.call(this, input instanceof URL ? input.href : input, init);
    };
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("doompile-audio-v1", 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(["recordings", "chunks"], "readwrite");
        for (const [id, seconds] of [[first, 27], [second, 11], [broken, 4]] as const) {
          const key = owner + "|" + id;
          tx.objectStore("recordings").add({
            key, owner, chunks: 1,
            recording: {
              id, userId: user.id, apiOrigin: "", kind: "voice", source: "browser", dailyDate: day,
              mimeType: "audio/ogg", bytes: bytes.length, durationMs: seconds * 1000,
              startedAt: new Date(Date.now() - seconds * 60000).toISOString(),
              status: id === broken ? "interrupted" : "ready", playable: id !== broken,
              ...(id === broken && { error: "Не удалось восстановить аудио после закрытия вкладки." }),
            },
          });
          if (id !== broken)
            tx.objectStore("chunks").add({ key: key + "|0000000000", bytes: new Uint8Array(bytes).buffer });
        }
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error);
        db.close();
      };
    });
    window.dispatchEvent(new Event("focus"));
    return sent;
  }, { first, second, broken, day, bytes: [...bytes] });
  await expect(id("recording-result")).toContainText("Не удалось восстановить аудио");
  await page.getByRole("button", { name: "Закрыть уведомление о записи" }).click();
  await expect(id("recording-result")).toHaveCount(0);
  const rows = id("sync-item-audio");
  await expect(rows).toHaveCount(3);
  const large = rows.filter({ hasText: "Файл слишком большой" });
  const unavailable = rows.filter({ hasText: "Сервер не принял файл" });
  const lost = rows.filter({ hasText: "Запись не воспроизводится" });
  await expect(large.getByTestId("sync-open-audio")).toContainText("0:27");
  await expect(unavailable.getByTestId("sync-open-audio")).toContainText("0:11");
  const body = { type: "audio/ogg", size: bytes.length };
  expect(await uploads.jsonValue()).toEqual({ 413: body, 503: body });
  await expect(lost).toContainText("Запись не воспроизводится. Попробуй сохранить оригинал.");
  await expect(lost.getByTestId("sync-open-audio")).toHaveCount(0);
  await expect(id("profile-save-status")).toHaveText("Синхронизация не завершена");
  const download = page.waitForEvent("download");
  await unavailable.getByTestId("sync-export-audio").click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`Doompile-${second}.ogg`);
  expect(await readFile(await file.path())).toEqual(bytes);
  await lost.getByTestId("sync-export-audio").click();
  await expect(lost.getByRole("alert")).toHaveText(
    "Запись не воспроизводится. Не удалось открыть оригинал. Проверь файл на устройстве.",
  );
  await expect(lost).not.toContainText("Попробуй сохранить оригинал");
  await expect(large).toContainText("Файл слишком большой. Сохрани оригинал на устройстве.");
  await expect(large).not.toContainText("Не удалось открыть оригинал");
  await expect(id("recording-result")).toHaveCount(0);
  await id("sync-retry").scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("profile-audio-originals.png") });
});
