import type { Remote } from './repository';
import type { Note } from './model';

export function apiRemote(origin: string, userId: string, token?: string): Remote {
  const headers = { 'Content-Type': 'application/json', 'X-Doompile-User-ID': userId, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const request = (path: string, init?: RequestInit) => fetch(`${origin}${path}`, { ...init, headers, credentials: token ? 'omit' : 'same-origin', signal: AbortSignal.timeout(15000), cache: 'no-store' });
  return {
    async list() {
      const response = await request('/api/v2/notes');
      if (!response.ok) throw new Error(`sync ${response.status}`);
      return (await response.json()).notes as Note[];
    },
    async put(note, baseRevision) {
      const response = await request(`/api/v2/notes/${note.id}`, { method: 'PUT', body: JSON.stringify({ note, baseRevision }) });
      if (response.status === 409) return { current: (await response.json()).current as Note | null };
      if (!response.ok) throw new Error(`sync ${response.status}`);
      return { note: (await response.json()).note as Note };
    },
  };
}
