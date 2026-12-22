/** The URL contains opaque IDs only. Native Calendar and note mentions use
 * the registered scheme. A copied URL in a browser also works without the app. */
export type NoteTarget = { id: string; meeting?: string };
const id = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const route = new RegExp("^doompile://notes?/(" + id + ")(?:\\?meeting=(" + id + "))?$", "i");

export function noteURL(noteId: string, meeting?: string) {
  return "doompile://notes/" + noteId + (meeting ? "?meeting=" + meeting : "");
}

export function parseNoteURL(value: unknown): NoteTarget | null {
  if (typeof value !== "string" || value.length > 110 || /\s/.test(value)) return null;
  const match = route.exec(value);
  return match ? {
    id: match[1].toLowerCase(),
    ...(match[2] && { meeting: match[2].toLowerCase() }),
  } : null;
}

export function noteTarget(url: string | null, origin: string): NoteTarget | null {
  if (url && origin && url.startsWith(origin + "/notes/")) {
    return parseNoteURL("doompile:/" + url.slice(origin.length));
  }
  return parseNoteURL(url);
}
