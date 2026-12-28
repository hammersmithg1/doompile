import { maxBatch, maxFileBytes, type LocalAttachment } from "./attachments";

/** Only display values enter the editor. Commands are resolved against
 * the live note by the host, never by trusting titles from the web view. */
export type PropertyRow = {
  id: string;
  name: string;
  kind: "text" | "number" | "date" | "checkbox" | "note";
  text: string;
  checked?: boolean;
  target?: string;
  unavailable?: boolean;
};
export type RelatedRow = {
  id: string;
  title: string;
  reason?: string;
  task?: { status: "todo" | "doing" | "done"; deadline?: string; overdue?: boolean };
};
export type InlineDetails = {
  preview?: string;
  subtasks: { id: string; title: string; checked: boolean }[];
  activity?: number;
};

export type NoteContext = {
  inline?: Record<string, InlineDetails>;
  parent?: { id: string; title: string };
  fields: PropertyRow[];
  children: RelatedRow[];
  backlinks: RelatedRow[];
};

// Mentions use an ordinary, portable link. Old clients and exported notes
// retain both its visible text and the working web URL.
export const mentionTitle = "Упоминание";
export type MentionResult = { request: string; person?: { id: string; title: string } };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const query = /^[\p{L}\p{M}\p{N}_.+-]{0,64}$/u;
export function mentionId(href: string, origin?: string) {
  if (!origin || !href.startsWith(origin + "/notes/")) return;
  const id = href.slice(origin.length + 7);
  return uuid.test(id) ? id : undefined;
}
export function mentionQuery(value: string) {
  return value.length <= 64 && query.test(value);
}
export type NoteAction =
  | { action: "annotate"; text: string; from: number; to: number }
  | { action: "add-property" | "add-task" | "add-child" }
  | { action: "mention"; id: string; query: string }
  | { action: "open" | "open-inline" | "open-activity" | "download" | "files-inserted"; id: string }
  | { action: "attach-files"; id: string; files: LocalAttachment[] }
  | { action: "open-subtask" | "check-subtask"; id: string; item: string; checked?: boolean }
  | { action: "edit-property"; id: string }
  | { action: "check-property" | "check-task"; id: string; checked: boolean };

export function noteAction(data: unknown, documentToken: string): NoteAction | undefined {
  if (!data || typeof data !== "object") return;
  const message = data as Record<string, unknown>;
  if (message.type !== "note-action" || !documentToken || message.documentToken !== documentToken) return;
  const { action, id, checked } = message;
  if (action === "add-property" || action === "add-task" || action === "add-child") return { action };
  if (action === "annotate") {
    const { text, from, to } = message;
    if (typeof text === "string" && text.trim() && text.length <= 32000 &&
        typeof from === "number" && Number.isSafeInteger(from) && from >= 0 &&
        typeof to === "number" && Number.isSafeInteger(to) && to > from && to - from >= text.length)
      return { action, text, from, to };
    return;
  }
  if (typeof id !== "string" || !uuid.test(id)) return;
  if (action === "mention" && typeof message.query === "string" && mentionQuery(message.query))
    return { action, id, query: message.query };
  if (action === "attach-files" && Array.isArray(message.files) && message.files.length && message.files.length <= maxBatch) {
    let length = 0;
    for (const file of message.files) {
      if (!file || typeof file.data !== "string" || typeof file.name !== "string" || file.name.length > 255) return;
      length += file.data.length;
    }
    if (length <= maxFileBytes * 4 / 3 + maxBatch * 64) return { action, id, files: message.files };
  }
  if (action === "open" || action === "download" || action === "files-inserted" || action === "open-inline" || action === "open-activity" || action === "edit-property") return { action, id };
  if ((action === "open-subtask" || action === "check-subtask") && typeof message.item === "string" &&
      uuid.test(message.item) && (action === "open-subtask" || typeof checked === "boolean"))
    return { action, id, item: message.item, ...(typeof checked === "boolean" && { checked }) };
  if ((action === "check-property" || action === "check-task") && typeof checked === "boolean")
    return { action, id, checked };
}
