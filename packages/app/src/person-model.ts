import type { JSONContent } from "@tiptap/core";
import { dailyNoteDate, uuidPattern } from "./daily";
import { newNote, uuid, type Note } from "./model";
import { noteProperties, propertyNameKey, propertyNameLimit, sameProperty, type NoteProperty } from "./properties";
import { inTrash } from "./trash";

/** Only a note ID and an explicitly chosen name cross the repository boundary.
 * iOS identifiers and unapplied search results stay in the local directory. */
export type PersonTarget = { id: string; create?: string };
export type Assignment = { before: NoteProperty | null; target: PersonTarget | null };
export const isPerson = (note?: Note): note is Note & { content: { attrs: { person: true } } } =>
  !!note && note.content.attrs?.person === true && !note.deletedAt && !dailyNoteDate(note) && !inTrash(note);

export function personDraft(target: PersonTarget, existing?: Note): Note | null {
  if (!uuidPattern.test(target.id)) return null;
  if (target.create !== undefined) {
    const title = target.create.trim();
    if (existing || !title || title.length > 500 || /[\u0000-\u001f]/.test(title)) return null;
    return {
      ...newNote(), id: target.id, title,
      content: { type: "doc", attrs: { editorVersion: 2, person: true }, content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: title }] }, { type: "paragraph" },
      ] },
    };
  }
  if (!existing || existing.id !== target.id || existing.deletedAt || inTrash(existing) || dailyNoteDate(existing)) return null;
  if (isPerson(existing)) return existing;
  return { ...existing, content: { ...existing.content, attrs: { ...existing.content.attrs, person: true } } };
}

export function personAliases(note: Note) {
  return isPerson(note) ? noteProperties(note)
    .flatMap(field => field.kind === "text" && field.value ? [field.value] : []) : [];
}
const compact = (value: string) => value.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
const compactPhone = (value: string) => /^[\d\s+().-]+$/.test(value) ? value.replace(/\D/g, "") : "";
export function personMatches(note: Note, query: string) {
  if (note.deletedAt || dailyNoteDate(note) || inTrash(note)) return false;
  const text = compact(query);
  if (!text || compact(note.title).includes(text)) return true;
  const digits = compactPhone(text);
  return personAliases(note).some(alias =>
    compact(alias).includes(text) || (!!digits && compactPhone(alias).includes(digits)));
}

export function uniqueFieldName(note: Note, name: string) {
  const keys = new Set(noteProperties(note).map(f => propertyNameKey(f.name)));
  const base = name.trim().slice(0, propertyNameLimit).trim();
  if (!base) return "";
  let next = base;
  for (let i = 2; keys.has(propertyNameKey(next)); i++) {
    const suffix = " " + i;
    next = base.slice(0, propertyNameLimit - suffix.length).trim() + suffix;
  }
  return next;
}

// Also recognize the names used before the dedicated assignment control.
const assignmentNames = ["Исполнитель", "Ведёт", "Ответственный"];
export function assignedField(note?: Note): NoteProperty | null {
  if (!note) return null;
  for (const name of assignmentNames) {
    const match = noteProperties(note).find(f => f.kind === "note" && compact(f.name) === compact(name));
    if (match) return match;
  }
  return null;
}

export function withAssignment(note: Note, { before, target }: Assignment): JSONContent | null {
  const current = assignedField(note);
  if (before ? !current || !sameProperty(current, before) : current) return null;
  if (target?.id === note.id) return null;
  const fields = noteProperties(note);
  if (current) {
    // Removing an assignee never deletes a custom property or its note.
    return { ...note.content, attrs: { ...note.content.attrs, properties: fields.map(f => f.id === current.id
      ? { ...f, value: target?.id ?? null } : f) } };
  }
  if (!target) return note.content;
  const name = assignmentNames.find(label => !fields.some(f => compact(f.name) === compact(label)));
  if (!name) return null;
  // Two devices assigning a previously unassigned task edit one field.
  const id = fields.some(f => f.id === note.id) ? uuid() : note.id;
  const property: NoteProperty = { id, kind: "note", name, value: target.id };
  return { ...note.content, attrs: { ...note.content.attrs, properties: [...fields, property] } };
}
