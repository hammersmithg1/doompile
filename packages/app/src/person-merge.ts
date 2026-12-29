import type { JSONContent } from "@tiptap/core";
import { documentText, noteDocument } from "../../editor/src/content";
import { mentionId } from "../../editor/src/note-context";
import { eventForNote } from "./agenda";
import { noteParentId, uuidPattern } from "./daily";
import { emptyDocument, uuid, type Note } from "./model";
import { isPerson, uniqueFieldName } from "./person-model";
import { noteProperties, propertyNameKey, type NoteProperty } from "./properties";
import { isTaskNote } from "./task-pages";

/** A retired ID stays recognizable by other devices, old URLs and local
 * contact bindings. The tombstone itself contains no copy of the card. */
export function personRedirect(note: Note) {
  const id = note.content.attrs?.personMergedInto;
  return note.deletedAt && typeof id === "string" && uuidPattern.test(id) && id !== note.id ? id : undefined;
}

export function retiredPerson(note: Note, into: string) {
  const now = new Date().toISOString();
  return { ...note, updatedAt: now, deletedAt: now, title: "", preview: "",
    content: { ...emptyDocument(), attrs: { personMergedInto: into } } };
}

function combinedFields(primary: Note, other: Note) {
  const fields = [...noteProperties(primary)];
  const names = new Set([primary.title, ...fields.flatMap(f => f.kind === "text" && f.value ? [f.value] : [])]
    .map(propertyNameKey));
  function append(field: NoteProperty) {
    if (fields.some(f => f.kind === field.kind && propertyNameKey(f.name) === propertyNameKey(field.name) &&
        f.value === field.value)) return;
    const name = uniqueFieldName({ ...primary, content: { ...primary.content, attrs: { properties: fields } } }, field.name);
    const id = fields.some(f => f.id === field.id) ? uuid() : field.id;
    fields.push({ ...field, id, name });
    if (field.kind === "text" && field.value) names.add(propertyNameKey(field.value));
  }
  for (const field of noteProperties(other)) append(field);
  const title = other.title.trim();
  if (title && !names.has(propertyNameKey(title)))
    append({ id: uuid(), name: "Другое имя", kind: "text", value: title });
  // References between the two cards would otherwise be invalid self-links.
  return fields.map(f => f.kind === "note" && (f.value === other.id || f.value === primary.id) ? { ...f, value: null } : f);
}

function combinedDocument(primary: Note, other: Note) {
  const doc = noteDocument(primary);
  const body = [...(doc.content ?? [])];
  const extra = [...(noteDocument(other).content ?? [])];
  const first = extra[0];
  // Retain a title block with formatting, links or other embedded content.
  if (first?.type === "heading" && !first.attrs?.captureId && documentText(first).trim() === other.title &&
      first.content?.every(n => n.type === "text" && !n.marks?.length)) extra.shift();
  const placeholder = (node?: JSONContent) => node?.type === "paragraph" && !node.content?.length && !node.attrs?.captureId;
  if (extra.length === 1 && placeholder(extra[0])) extra.pop();
  if (extra.length && body.length > 1 && placeholder(body.at(-1))) body.pop();
  const fields = combinedFields(primary, other);
  const attrs = { ...doc.attrs };
  delete attrs.contactTitle;
  if (fields.length) attrs.properties = fields;
  if (other.content.attrs?.favorite) attrs.favorite = true;
  return { ...doc, attrs, content: [...body, ...extra] };
}

/** Rewrite structural IDs and only links to this workspace. Literal text,
 * foreign hosts, attachment IDs and unrelated attributes are untouched. */
function retarget(doc: JSONContent, from: string, to: string, origin?: string): JSONContent {
  function visit(node: JSONContent): JSONContent {
    let next = node;
    if ((node.type === "noteLink" || node.type === "meetingLink") && node.attrs?.noteId === from)
      next = { ...next, attrs: { ...next.attrs, noteId: to } };
    node.marks?.forEach((mark, i) => {
      if (mark.type !== "link" || typeof mark.attrs?.href !== "string" || mentionId(mark.attrs.href, origin) !== from) return;
      if (next.marks === node.marks) next = { ...next, marks: [...node.marks!] };
      next.marks![i] = { ...mark, attrs: { ...mark.attrs, href: origin + "/notes/" + to } };
    });
    node.content?.forEach((child, i) => {
      const replacement = visit(child);
      if (replacement === child) return;
      if (next.content === node.content) next = { ...next, content: [...node.content!] };
      next.content![i] = replacement;
    });
    return next;
  }
  let next = visit(doc);
  const attrs = doc.attrs;
  if (!attrs) return next;
  const patch: Record<string, unknown> = {};
  for (const key of ["parentId", "taskSourceId"]) if (attrs[key] === from) patch[key] = to;
  const fields: NoteProperty[] | undefined = attrs.properties;
  if (fields?.some(f => f.kind === "note" && f.value === from))
    patch.properties = fields.map(f => f.kind === "note" && f.value === from ? { ...f, value: to } : f);
  if (Object.keys(patch).length) next = { ...next, attrs: { ...attrs, ...patch } };
  return next;
}

/** Preflight the complete plan before changing any note. A task or a series
 * can be kept as the primary, but its own lifecycle cannot be folded away. */
export function personMergePlan(notes: ReadonlyMap<string, Note>, primary: Note, other: Note, origin?: string) {
  if (!isPerson(primary) || !isPerson(other) || primary.id === other.id) return;
  if (isTaskNote(other) || eventForNote(other) || other.content.attrs?.activity?.length ||
      other.content.attrs?.taskSourceId || other.content.attrs?.seriesId) return;
  const visited = new Set<string>();
  for (let ancestor: Note | undefined = primary; ancestor; ancestor = notes.get(noteParentId(ancestor) ?? "")) {
    if (ancestor.id === other.id || visited.has(ancestor.id)) return;
    visited.add(ancestor.id);
  }
  if (primary.content.attrs?.taskSourceId === other.id) return;
  const replace = (doc: JSONContent) => retarget(doc, other.id, primary.id, origin);
  const edits = new Map<Note, JSONContent>([[primary, replace(combinedDocument(primary, other))]]);
  for (const note of notes.values()) {
    if (note.deletedAt || note.id === primary.id || note.id === other.id) continue;
    const content = replace(note.content);
    if (content !== note.content) edits.set(note, content);
  }
  return edits;
}
