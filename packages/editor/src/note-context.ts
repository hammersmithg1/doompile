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
export type NoteAction =
  | { action: "add-property" | "add-task" | "add-child" }
  | { action: "open"; id: string }
  | { action: "edit-property"; id: string }
  | { action: "check-property" | "check-task"; id: string; checked: boolean };

export function noteAction(data: unknown, documentToken: string): NoteAction | undefined {
  if (!data || typeof data !== "object") return;
  const message = data as Record<string, unknown>;
  if (message.type !== "note-action" || !documentToken || message.documentToken !== documentToken) return;
  const { action, id, checked } = message;
  if (action === "add-property" || action === "add-task" || action === "add-child") return { action };
  if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return;
  if (action === "open" || action === "edit-property") return { action, id };
  if ((action === "check-property" || action === "check-task") && typeof checked === "boolean")
    return { action, id, checked };
}
