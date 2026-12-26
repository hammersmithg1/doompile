export type AppPage = "notes" | "files" | "daily" | "tasks" | "profile";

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
