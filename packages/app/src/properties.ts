import type { JSONContent } from "@tiptap/core";
import { uuidPattern, validDateKey } from "./daily";
import type { Note } from "./model";

export const propertyKinds = {
  text: "Текст",
  note: "Заметка",
  date: "Дата",
  number: "Число",
  checkbox: "Флажок",
} as const;

export type PropertyKind = keyof typeof propertyKinds;
/** The same document owns the text, task metadata and user-defined fields.
 * A reference stores only an ID. Its title and reverse link are projections. */
export type NoteProperty = { id: string; name: string } & (
  | { kind: "text" | "date" | "note"; value: string | null }
  | { kind: "number"; value: number | null }
  | { kind: "checkbox"; value: boolean }
);

export const propertyNameLimit = 64;
export const propertyTextLimit = 1000;
export const propertyLimit = 128;
export const propertyNameKey = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

export function validProperties(value: unknown, owner?: string): value is NoteProperty[] {
  if (!Array.isArray(value) || value.length > propertyLimit) return false;
  const ids = new Set<string>();
  return value.every((field) => {
    if (!field || typeof field !== "object" || Array.isArray(field) ||
        Object.keys(field).some((key) => !["id", "name", "kind", "value"].includes(key))) return false;
    const { id, name, kind, value } = field;
    if (typeof id !== "string" || !uuidPattern.test(id) || ids.has(id) || typeof name !== "string" ||
        !name || name !== name.trim() || name.length > propertyNameLimit || /[\u0000-\u001f]/.test(name)) return false;
    ids.add(id);
    switch (kind) {
      case "text": return value === null || (typeof value === "string" && value.length <= propertyTextLimit);
      case "number": return value === null || Number.isFinite(value);
      case "checkbox": return typeof value === "boolean";
      case "date": return value === null || validDateKey(value);
      case "note": return value === null || (typeof value === "string" && uuidPattern.test(value) && value !== owner);
      default: return false;
    }
  });
}

export function noteProperties(note: Note): NoteProperty[] {
  const fields = note.content.attrs?.properties;
  return Array.isArray(fields) ? fields : [];
}

export function sameProperty(a: NoteProperty, b: NoteProperty) {
  return a.id === b.id && a.name === b.name && a.kind === b.kind && a.value === b.value;
}

/** Properties are rendered alongside the editor, outside its text undo stack.
 * The repository always folds editor writes into the latest document. */
export function editorBody(doc: JSONContent): JSONContent {
  if (!doc.attrs || !("properties" in doc.attrs || "person" in doc.attrs || "contactTitle" in doc.attrs || "treeOrder" in doc.attrs || "boardRank" in doc.attrs || "activity" in doc.attrs)) return doc;
  const { properties: _properties, person: _person, contactTitle: _contactTitle, treeOrder: _treeOrder, boardRank: _boardRank, activity: _activity, ...attrs } = doc.attrs;
  return { ...doc, attrs };
}
