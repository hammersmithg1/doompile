export type AppPage = "notes" | "files" | "daily" | "tasks" | "profile";

// UIKit and the full-width WKWebView must agree about the first touch.
// The first block grip is centred at 21 pt.
export const backSwipeEdge = 16;

export type FileLocation = { folder: string | null; trash: boolean; search: boolean };

export function previousDirectory(
  route: FileLocation,
  items: readonly { id: string; parentId: string | null; trashedAt?: string | null }[],
): FileLocation | undefined {
  if (route.search) return { ...route, search: false };
  if (!route.trash && !route.folder) return;
  const parent = route.folder && items.find(item => item.id === route.folder)?.parentId;
  // A refresh may have removed the parent while this folder was open.
  const folder = parent && parent !== route.folder && items.some(item => item.id === parent && !item.trashedAt)
    ? parent : null;
  return { folder, trash: false, search: false };
}

export type NoteTrail = {
  current?: string;
  ancestors: string[];
  search: boolean;
};

export const emptyTrail: NoteTrail = { ancestors: [], search: false };

// Observe the selection itself so links, newly-created children, task sources
// and direct native opens all follow the same path. A link to an earlier
// document unwinds the path instead of creating a loop.
export function visitDocument(trail: NoteTrail, id: string | undefined, search: boolean): NoteTrail {
  if (!id) return !trail.current && trail.search === search ? trail : { ancestors: [], search };
  if (id === trail.current) return trail;
  const previous = trail.ancestors.indexOf(id);
  const ancestors = previous >= 0 ? trail.ancestors.slice(0, previous)
    : trail.current ? [...trail.ancestors, trail.current] : [];
  return { current: id, ancestors, search: trail.search };
}

// Resolve the live predecessor for both the gesture preview and the button.
// An intermediate note may have been deleted on a different device.
export function previousDocument<T extends { id: string }>(trail: NoteTrail, notes: readonly T[]): T | undefined {
  for (let i = trail.ancestors.length - 1; i >= 0; i--) {
    const note = notes.find(item => item.id === trail.ancestors[i]);
    if (note) return note;
  }
}

export interface OpenDocumentTab {
  noteId: string;
  title: string;
  daily: boolean;
}

// Reserve the section and create buttons at both ends. Paging by whole tabs
// avoids orphaned close buttons when the sidebar or the window changes size.
export function tabLayout(width: number, count: number, selected: number, previous: number) {
  const compact = width < 410 && count > 0;
  const gap = 4;
  const available = width - (compact ? 38 : 130) - gap - 36;
  const minTab = 122;
  const overflow = count > 1 && count * (minTab + gap) > available;
  const room = overflow ? available - 30 - gap : available;
  const capacity = Math.max(1, Math.floor(room / (minTab + gap)));
  const tabWidth = Math.max(0, Math.min(226, Math.floor(room / Math.max(1, Math.min(capacity, count))) - gap));
  const last = Math.max(0, count - capacity);
  const current = Math.min(previous, last);
  const first = selected < 0 ? current : Math.max(selected - capacity + 1, Math.min(current, selected));
  return { compact, first, capacity, tabWidth, overflow };
}
