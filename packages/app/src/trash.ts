import type { JSONContent } from "@tiptap/core";
import { dailyNoteDate, isCaptureNode, validDateKey, uuidPattern, type DailyCapture } from "./daily";
import { documentText, type Note } from "./model";
import { audioTime } from "./recording-types";

export type Deletion = "note" | "meeting" | "fragment" | "message" | "unlink";

export function inTrash(note: Note) {
  const at = note.content.attrs?.trashedAt;
  return typeof at === "string" && Number.isFinite(Date.parse(at));
}

export function resolveCapture(item: DailyCapture, day: string, target?: Note): { kind: Deletion; fragment?: JSONContent } {
  if (!item.noteId) return { kind: "message" };
  if (!target || target.deletedAt || inTrash(target) || dailyNoteDate(target) || target.id !== item.noteId)
    return { kind: "unlink" };
  if (item.kind === "meeting") return { kind: target.id === item.id ? "meeting" : "unlink" };
  const attrs = target.content.attrs;
  const blocks = target.content.content ?? [];
  if (attrs?.inboxOriginId === item.id) return { kind: "note" };
  // Earlier versions wrote sourceDate only when creating a whole note.
  // Filing into an older document never transfers ownership of that document.
  if (
    !attrs?.inboxOriginId &&
    attrs?.sourceDate === day &&
    (target.createdAt === item.capturedAt || blocks[0]?.attrs?.captureId === item.id)
  )
    return { kind: "note" };
  let fragment: JSONContent | undefined;
  for (const block of blocks) {
    if (block.attrs?.captureId !== item.id) continue;
    if (fragment) return { kind: "unlink" };
    fragment = block;
  }
  return fragment ? { kind: "fragment", fragment } : { kind: "unlink" };
}

export function deletionFor(item: DailyCapture, day: string, target?: Note) {
  return resolveCapture(item, day, target).kind;
}

/** Use the live, uniquely identified block, including edits made on another
 * device. Never copy a private excerpt into a second document as link metadata. */
export function fragmentText(fragment: JSONContent) {
  if (fragment.type === "audio" && Number.isFinite(fragment.attrs?.durationMs))
    return "Голосовое сообщение · " + audioTime(fragment.attrs!.durationMs);
  return documentText(fragment).trim().replace(/\s+/g, " ") || "Фрагмент без текста";
}

export function trashTitle(note: Note) {
  const kind = note.content.attrs?.trashKind;
  const removed = note.content.content?.at(-1);
  if (kind === "fragment" && removed) return fragmentText(removed);
  return note.title.trim() || "Без названия";
}

export const deletionLabels = {
  note: {
    title: "Удалить заметку?",
    label: "Удалить заметку",
    detail: "Заметка целиком попадёт в корзину, а ссылка исчезнет из инбокса.",
  },
  meeting: {
    title: "Удалить встречу?",
    label: "Удалить встречу",
    detail: "В корзину попадут аудио и заметки этой встречи.",
  },
  fragment: {
    title: "Удалить фрагмент?",
    label: "Удалить фрагмент",
    detail: "В корзину попадёт только добавленный фрагмент. Остальная заметка сохранится.",
  },
  message: {
    title: "Удалить сообщение?",
    label: "Удалить сообщение",
    detail: "Сообщение можно будет восстановить из корзины.",
  },
  unlink: { title: "Убрать ссылку?", label: "Убрать из инбокса", detail: "Содержимое заметки не изменится." },
};

/** Recreate exactly the original inbox entry. Stored fragments contain their
 * actual blocks. An owned page only needs a compact receipt for its link. */
export function removedCapture(note: Note): JSONContent | null {
  const attrs = note.content.attrs;
  if (!attrs || !validDateKey(attrs.trashDay) || !inTrash(note)) return null;
  if (attrs.trashKind === "message" || attrs.trashKind === "fragment") {
    const block = note.content.content?.[0];
    return block && isCaptureNode(block) ? block : null;
  }
  if (!uuidPattern.test(attrs.trashCaptureId) || !Number.isFinite(Date.parse(attrs.trashCapturedAt)))
    return null;
  const meeting = attrs.trashKind === "meeting";
  return {
    type: meeting ? "meetingLink" : "noteLink",
    attrs: {
      noteId: note.id,
      title: note.title || (meeting ? "Встреча" : "Без названия"),
      captureId: attrs.trashCaptureId,
      capturedAt: attrs.trashCapturedAt,
      startedAt: attrs.trashCapturedAt,
      durationMs: meeting ? attrs.trashDuration : 0,
    },
  };
}

export function withoutTrash(content: JSONContent) {
  const attrs = { ...content.attrs };
  for (const key of [
    "trashedAt",
    "trashDay",
    "trashKind",
    "trashIndex",
    "trashTargetIndex",
    "trashCaptureId",
    "trashCapturedAt",
    "trashDuration",
    "trashDayId",
  ])
    delete attrs[key];
  return { ...content, attrs };
}

export function insertAt(doc: JSONContent, block: JSONContent, index: unknown): JSONContent {
  const content = [...(doc.content ?? [])];
  content.splice(
    typeof index === "number" && Number.isSafeInteger(index) && index >= 0 ? index : content.length,
    0,
    block,
  );
  return { ...doc, content };
}
