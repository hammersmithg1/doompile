import type { Remote } from "./repository";
import { emptyDocument, type Note } from "./model";
import { fetchWithTimeout, responseError } from "./network";

export function apiRemote(
  origin: string,
  userId: string,
  token?: string,
  onUnauthorized?: () => void,
): Remote {
  const headers = {
    "Content-Type": "application/json",
    "X-Doompile-User-ID": userId,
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
    async list() {
      const response = await request("/api/v2/notes");
      if (!response.ok) throw await responseError(response);
      return (await response.json()).notes as Note[];
    },
    async put(note, baseRevision) {
      // Deleting an oversized rejected draft must not upload its large body again.
      const outgoing = note.deletedAt
        ? { ...note, content: emptyDocument(), preview: "" }
        : note;
      const response = await request(`/api/v2/notes/${note.id}`, {
        method: "PUT",
        body: JSON.stringify({ note: outgoing, baseRevision }),
      });
      if (response.status === 409)
        return { current: (await response.json()).current as Note | null };
      if (!response.ok) throw await responseError(response);
      return { note: (await response.json()).note as Note };
    },
  };
}
