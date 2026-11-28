import type { JSONContent } from "@tiptap/core";
import type { Note } from "./model";
import { documentText } from "./model";

export type NoteMetadata = { parentId?: string | null; favorite?: boolean };
export type DailyCapture = {
  id: string;
  text: string;
  capturedAt: string;
  node: JSONContent;
};
export type DailyTask = { id: string; text: string; checked: boolean };
const uuidPattern =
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
      typeof node.attrs?.capturedAt === "string" ? node.attrs.capturedAt : "",
    node,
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
    if (node.type === "taskItem") {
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
