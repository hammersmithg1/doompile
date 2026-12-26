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
export type NoteContext = {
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
  | { action: "open"; id: string }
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
  if (action === "open" || action === "edit-property") return { action, id };
  if ((action === "check-property" || action === "check-task") && typeof checked === "boolean")
    return { action, id, checked };
}
