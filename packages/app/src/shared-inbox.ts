import { quickCaptureNode, validDateKey, uuidPattern } from "./daily";
import type { Photos } from "./photos";
import type { NotesRepository } from "./repository";

type SharedItem = { id: string; day: string; capturedAt: string; text: string; photo?: string };
export type SharedInboxBridge = {
  bind: (account: string) => Promise<boolean>;
  next: (account: string) => Promise<SharedItem | null>;
  acknowledge: (account: string, id: string) => Promise<void>;
};

/** Keep one photo in memory. An interrupted handoff can replay after a
 * successful disk write, so both the message and media IDs are stable. */
export async function receiveSharedItems(
  bridge: SharedInboxBridge,
  repository: NotesRepository,
  photos: Photos,
  active: () => boolean,
) {
  const account = repository.key;
  let received = 0;
  while (active()) {
    const item = await bridge.next(account);
    if (!active() || !item) break;
    const { id, day, capturedAt, text, photo } = item;
    if (
      !uuidPattern.test(id) ||
      !validDateKey(day) ||
      !Number.isFinite(Date.parse(capturedAt)) ||
      typeof text !== "string" ||
      text.length > 8192 ||
      (!text.trim() && !photo)
    )
      throw new Error("Проверь сохранённый материал.");
    const node = photo
      ? {
          type: "photo",
          attrs: { photoId: await photos.store(photo, id), caption: text, captureId: id, capturedAt },
        }
      : quickCaptureNode(id, text, capturedAt);
    if (!active()) break;
    received += repository.importNotes([], [{ day, node }]);
    await repository.flush();
    if (!active()) break;
    await bridge.acknowledge(account, id);
    if (photo) void photos.sync();
  }
  return received;
}
