import type { JSONContent } from "@tiptap/core";
import type { Note, RecordingMetadata } from "./model";
import { documentText } from "./model";

export type NoteMetadata = { parentId?: string | null; favorite?: boolean };
export type DailyCapture = {
  id: string;
  text: string;
  capturedAt: string;
  node: JSONContent;
  kind: "text" | "audio" | "meeting" | "photo" | "note";
  photoId?: string;
  audioId?: string;
  noteId?: string;
  durationMs?: number;
  waveform?: string;
};
export type DailyTask = { id: string; text: string; checked: boolean };
export const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function localDateKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
export function validDateKey(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day, 12);
  return year >= 1000 && localDateKey(date) === value;
}
export function dateFromKey(value: string): Date {
  if (!validDateKey(value)) throw new Error("Invalid daily date");
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day, 12);
}
export function addDays(value: string, amount: number): string {
  const date = dateFromKey(value);
  date.setDate(date.getDate() + amount);
  return localDateKey(date);
}
/** A daily document has the same ID on every device in the account. */
export function dailyNoteId(date: string): string {
  if (!validDateKey(date)) throw new Error("Invalid daily date");
  return `d411da7e-0000-8000-8000-${date.replace(/-/g, "")}0000`;
}
export function dailyNoteDate(
  note: Pick<Note, "content"> | null | undefined,
): string | null {
  const value = note?.content.attrs?.dailyDate;
  return validDateKey(value) ? value : null;
}
export function noteParentId(
  note: Pick<Note, "id" | "content">,
): string | null {
  const value = note.content.attrs?.parentId;
  return typeof value === "string" &&
    uuidPattern.test(value) &&
    value !== note.id
    ? value
    : null;
}
export function noteIsFavorite(note: Pick<Note, "content">): boolean {
  return note.content.attrs?.favorite === true;
}
export function isCaptureNode(node: JSONContent): boolean {
  return (
    typeof node.attrs?.captureId === "string" &&
    uuidPattern.test(node.attrs.captureId)
  );
}
export function isDailyTaskList(node: JSONContent): boolean {
  return node.type === "taskList" && node.attrs?.dailyTasks === true;
}
export function dailyCaptures(
  note: Pick<Note, "content"> | null | undefined,
): DailyCapture[] {
  return (note?.content.content ?? []).filter(isCaptureNode).map((node) => ({
    id: String(node.attrs!.captureId),
    text: documentText(node),
    capturedAt:
      typeof node.attrs?.capturedAt === "string" && Number.isFinite(Date.parse(node.attrs.capturedAt)) ? node.attrs.capturedAt : "",
    node,
    kind: node.type === "audio" ? "audio" : node.type === "meetingLink" ? "meeting" : node.type === "photo" ? "photo" : node.type === "noteLink" ? "note" : "text",
    ...(node.type === "photo" && typeof node.attrs?.photoId === "string" ? { photoId: node.attrs.photoId } : {}),
    ...(node.type === "audio" && typeof node.attrs?.waveform === "string" && /^[a-f0-9]{36}$/.test(node.attrs.waveform) ? { waveform: node.attrs.waveform } : {}),
    ...(node.type === "audio" && typeof node.attrs?.audioId === "string" ? { audioId: node.attrs.audioId } : {}),
    ...((node.type === "meetingLink" || node.type === "noteLink") && typeof node.attrs?.noteId === "string" ? { noteId: node.attrs.noteId } : {}),
    ...(["audio", "meetingLink"].includes(node.type ?? "") && typeof node.attrs?.durationMs === "number" ? { durationMs: node.attrs.durationMs } : {}),
  }));
}
export function dailyBodyDocument(
  note: Pick<Note, "content"> | null | undefined,
): JSONContent {
  const content = (note?.content.content ?? []).filter(
    (node) => !isDailyTaskList(node) && !isCaptureNode(node),
  );
  return {
    type: "doc",
    attrs: { ...note?.content.attrs, editorVersion: 2 },
    content: content.length ? content : [{ type: "paragraph" }],
  };
}
export function dailyTasks(
  note: Pick<Note, "content"> | null | undefined,
): DailyTask[] {
  const tasks: DailyTask[] = [];
  function visit(node: JSONContent, path: number[]) {
    if (node.type === "taskItem" && !node.attrs?.checkOnly) {
      const ownContent = {
        ...node,
        content: (node.content ?? []).filter(
          (child) => child.type !== "taskList",
        ),
      };
      tasks.push({
        id: path.join("."),
        text: documentText(ownContent).trim(),
        checked: node.attrs?.checked === true,
      });
    }
    node.content?.forEach((child, index) => visit(child, [...path, index]));
  }
  note?.content.content?.forEach((node, index) => {
    if (isDailyTaskList(node)) visit(node, [index]);
  });
  return tasks;
}
export function emptyDailyDocument(date: string): JSONContent {
  if (!validDateKey(date)) throw new Error("Invalid daily date");
  return {
    type: "doc",
    attrs: { editorVersion: 2, dailyDate: date },
    content: [{ type: "paragraph" }],
  };
}
export function quickCaptureNode(
  id: string,
  text: string,
  capturedAt: string,
): JSONContent {
  return {
    type: "paragraph",
    attrs: { captureId: id, capturedAt },
    content: text
      .split(/\r?\n/)
      .flatMap((line, index) => [
        ...(index ? [{ type: "hardBreak" }] : []),
        ...(line ? [{ type: "text", text: line }] : []),
      ]),
  };
}

export function validRecordingMetadata(value: RecordingMetadata): boolean {
  return Boolean(value && uuidPattern.test(value.id) &&
    typeof value.startedAt === "string" && value.startedAt.length <= 40 && Number.isFinite(Date.parse(value.startedAt)) &&
    Number.isSafeInteger(value.durationMs) && value.durationMs > 0 && value.durationMs <= 7 * 24 * 60 * 60 * 1000 &&
    (value.title === undefined || (typeof value.title === "string" && value.title.length <= 500)) &&
    (value.status === undefined || value.status === "ready" || value.status === "interrupted"));
}

export function voiceCaptureNode(recording: RecordingMetadata): JSONContent {
  return { type: "audio", attrs: {
    id: recording.id, audioId: recording.id, startedAt: recording.startedAt,
    ...(recording.waveform && /^[a-f0-9]{36}$/.test(recording.waveform) ? { waveform: recording.waveform } : {}),
    durationMs: recording.durationMs, captureId: recording.id, capturedAt: recording.startedAt,
  } };
}

export function meetingRecordingNode(recording: RecordingMetadata): JSONContent {
  return { type: "meeting", attrs: {
    id: recording.id, title: recording.title?.trim() || "Встреча", startedAt: recording.startedAt,
    durationMs: recording.durationMs, audioId: recording.id, status: recording.status ?? "ready",
  }, content: [{ type: "paragraph" }] };
}

export function meetingCaptureNode(noteId: string, recording: RecordingMetadata): JSONContent {
  return { type: "meetingLink", attrs: {
    noteId, title: recording.title?.trim() || "Встреча", startedAt: recording.startedAt,
    durationMs: recording.durationMs, captureId: recording.id, capturedAt: recording.startedAt,
  } };
}
