import type { Remote } from "./repository";
import { emptyDocument, noteApiVersion, type Note } from "./model";
import { fetchWithTimeout, responseError } from "./network";
import type { NoteVersion, VersionPage } from "./history";
import { personRedirect } from "./person-merge";

export function apiRemote(
  origin: string,
  userId: string,
  token?: string,
  onUnauthorized?: () => void,
): Remote {
  const headers = {
    "Content-Type": "application/json",
    "X-Doompile-User-ID": userId,
    "X-Doompile-API-Version": noteApiVersion,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const request = async (path: string, init?: RequestInit) => {
    const response = await fetchWithTimeout(`${origin}${path}`, {
      ...init,
      headers,
      credentials: token ? "omit" : "same-origin",
      cache: "no-store",
    });
    if (response.status === 401) onUnauthorized?.();
    return response;
  };
  return {
    async changes(after) {
      const response = await request("/api/v2/notes" + (after ? "?after=" + encodeURIComponent(after) : ""));
      if (!response.ok) throw await responseError(response);
      return await response.json() as { notes: Note[]; cursor?: string };
    },
    async list() {
      const response = await request("/api/v2/notes");
      if (!response.ok) throw await responseError(response);
      return (await response.json()).notes as Note[];
    },
    async put(note, baseRevision, baseNote) {
      // Deleting an oversized rejected draft must not upload its large body again.
      const into = personRedirect(note);
      const outgoing = note.deletedAt
        ? { ...note, content: { ...emptyDocument(), ...(into && { attrs: { personMergedInto: into } }) }, preview: "" }
        : note;
      const response = await request(`/api/v2/notes/${note.id}`, {
        method: "PUT",
        body: JSON.stringify({ note: outgoing, baseRevision, ...(baseRevision === 0 && baseNote && !note.deletedAt ? { baseNote } : {}) }),
      });
      if (response.status === 409)
        return { current: (await response.json()).current as Note | null };
      if (!response.ok) throw await responseError(response);
      return { note: (await response.json()).note as Note };
    },
    async history(id, before) {
      const response = await request(`/api/v2/notes/${id}/history${before ? `?before=${before}` : ""}`);
      if (!response.ok) throw await responseError(response);
      return await response.json() as VersionPage;
    },
    async version(id, version) {
      const response = await request(`/api/v2/notes/${id}/history/${version}`);
      if (!response.ok) throw await responseError(response);
      return (await response.json()).version as NoteVersion;
    },
    async archive(version) {
      const response = await request(`/api/v2/notes/${version.note.id}/history/${version.id}`, {
        method: "PUT", body: JSON.stringify({ note: version.note }),
      });
      if (!response.ok) throw await responseError(response);
    },
  };
}
