import type { NoteContext, PropertyRow, RelatedRow } from "../../editor/src/note-context";
import { mentionId, mentionTitle } from "../../editor/src/note-context";
import { noteParentId } from "./daily";
import { dayLabel, propertyText, sourceLabel, taskOrder, type IndexedNote, type Task } from "./library";
import type { Note } from "./model";
import { noteProperties } from "./properties";

/** Resolve parents and incoming fields only from active local documents.
 * A child referring to its parent is listed once, with the field name. */
export function noteRelations({ rows, tasks }: { rows: IndexedNote[]; tasks: Task[] }, origin?: string) {
  const notes = new Map(rows.map(({ note }) => [note.id, note]));
  const pages = new Map<string, Task>();
  const incoming = new Map<string, Map<string, string[]>>();
  for (const task of tasks) if (task.pageId) pages.set(task.pageId, task);
  for (const { note, mentions } of rows) {
    const link = (target: string, reason?: string) => {
      if (target === note.id || !notes.has(target)) return;
      let sources = incoming.get(target);
      if (!sources) incoming.set(target, sources = new Map());
      let reasons = sources.get(note.id);
      if (!reasons) sources.set(note.id, reasons = []);
      if (reason) reasons.push(reason);
    };
    const parent = noteParentId(note);
    if (parent) link(parent);
    for (const field of noteProperties(note))
      if (field.kind === "note" && field.value) link(field.value, field.name);
    for (const href of mentions) {
      const id = mentionId(href, origin);
      if (id) link(id, mentionTitle);
    }
  }
  return { notes, pages, incoming };
}

export function fieldRows(note: Note, notes: ReadonlyMap<string, Note>): PropertyRow[] {
  return noteProperties(note).map((field) => {
    const text = propertyText(field, notes);
    return {
      id: field.id, name: field.name, kind: field.kind,
      text: field.kind === "date" && field.value ? dayLabel(field.value) :
        field.kind === "number" ? text.replace(".", ",") : text,
      ...(field.kind === "checkbox" ? { checked: field.value } : {}),
      ...(field.kind === "note" && field.value ? text ? { target: field.value } : { unavailable: true } : {}),
    };
  });
}

export function noteContext(
  note: Note, { notes, pages, incoming }: ReturnType<typeof noteRelations>, today: string,
): NoteContext | undefined {
  const parent = notes.get(noteParentId(note) ?? "");
  const children: RelatedRow[] = [], backlinks: RelatedRow[] = [];
  const sources = [...(incoming.get(note.id) ?? [])];
  sources.sort(([a], [b]) => {
    const left = pages.get(a), right = pages.get(b);
    if (left && right) return taskOrder(left, right);
    return Number(!!right) - Number(!!left);
  });
  for (const [id, reasons] of sources) {
    const page = notes.get(id)!;
    const task = pages.get(id);
    const container = notes.get(noteParentId(page) ?? "");
    const nested = container?.id === note.id;
    const group = nested ? children : backlinks;
    const detail = nested ? task?.relation : container && sourceLabel(container);
    group.push({
      id, title: sourceLabel(page), reason: [...reasons, detail].filter(Boolean).join(" · ") || undefined,
      ...(task && { task: {
        status: task.status,
        deadline: task.date === today ? "Сегодня" : task.date?.slice(0, 4) === today.slice(0, 4)
          ? dayLabel(task.date).replace(/ \d{4}$/, "") : task.date ? dayLabel(task.date) : undefined,
        overdue: !!task.date && task.date < today && !task.checked,
      } }),
    });
  }
  const fields = fieldRows(note, notes);
  if (!parent && !fields.length && !children.length && !backlinks.length) return;
  return { parent: parent ? { id: parent.id, title: sourceLabel(parent) } : undefined, fields, children, backlinks };
}
