import { createContext, useContext, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import type { ScreenView, ViewPage, DeviceCommand } from "./agents";
import type { Task } from "./library";

export const screenTasks = (rows: Task[]) => rows.slice(0, 120).map((t) => ({ id: t.noteId, path: t.path }));
type Read = () => Partial<ScreenView>;
type Navigation = { folder?: string | null; refresh?: boolean };

// Each mounted surface owns its cursor. Keep live readers here so opening a
// panel or changing dates never copies full documents or captures a password.
// Passive/covered navigation layers cannot overwrite the foreground cursor.
export class AgentScreen {
  private readers = new Map<ViewPage, Read>();
  private listeners = new Set<() => void>();
  private files?: (command: Navigation) => void;
  private queued?: Navigation;
  base?: () => ScreenView;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  publish = () => {
    for (const update of this.listeners) update();
  };
  register(page: ViewPage, fn: Read) {
    this.readers.set(page, fn);
    return () => {
      if (this.readers.get(page) === fn) {
        this.readers.delete(page);
        this.publish();
      }
    };
  }
  read = (): ScreenView | undefined => {
    const base = this.base?.();
    if (!base) return;
    // A people browser or the trash sheet can cover the settings page.
    // Avoid inheriting search text or an underlying editor in a modal.
    for (const page of ["people", "trash"] as const) {
      const overlay = this.readers.get(page);
      if (overlay) return { page, date: base.date, today: base.today, ...overlay() };
    }
    const read = this.readers.get(base.page);
    return { ...base, ...read?.() };
  };
  // React navigation, native tab transitions and loading a drive directory
  // finish independently. A frame count cannot establish which route won.
  afterOpen(cmd: DeviceCommand, timeout = 9000): Promise<ScreenView | undefined> {
    return new Promise((resolve) => {
      const finish = (view?: ScreenView) => {
        clearTimeout(timer);
        off();
        if (!view && cmd.page === "files") this.queued = undefined;
        resolve(view);
      };
      const check = () => {
        const view = this.read();
        if (!view) return;
        if (cmd.noteId ? view.note !== cmd.noteId || view.page !== "note" : view.page !== cmd.page) return;
        if (cmd.date && view.date !== cmd.date) return;
        if (cmd.page === "files" && (!view.rows || view.folder !== cmd.folderId || view.filter === "trash"))
          return;
        if (cmd.page === "daily" && !this.readers.has("daily")) return;
        if (cmd.page === "tasks" && !view.tasks) return;
        if (cmd.page === "profile" && view.section !== cmd.section) return;
        finish(view);
      };
      const timer = setTimeout(() => finish(), timeout);
      const off = this.subscribe(check);
      check();
    });
  }
  // Only trigger a composer render when the visible chip actually changes.
  key = () => {
    if (!this.listeners.size) return "";
    const view = this.read();
    return view
      ? [view.page, view.note, view.date, view.folder, view.section, view.historical].join("/")
      : "";
  };
  drive = (action: Navigation) => {
    if (this.files) this.files(action);
    else if (action.folder !== undefined) this.queued = action;
  };
  onDrive(fn: NonNullable<AgentScreen["files"]>) {
    this.files = fn;
    if (this.queued) {
      const queued = this.queued;
      this.queued = undefined;
      fn(queued);
    }
    return () => {
      if (this.files === fn) this.files = undefined;
    };
  }
}
export const WorkspaceScreen = createContext<AgentScreen | undefined>(undefined);
export function useWorkspaceView(page: ViewPage, read: Read, active = true) {
  const screen = useContext(WorkspaceScreen);
  const ref = useRef(read);
  useLayoutEffect(() => {
    if (active && screen) return screen.register(page, () => ref.current());
  }, [active, screen, page]);
  useLayoutEffect(() => {
    ref.current = read;
    if (active) screen?.publish();
  });
}
export function useAttachedScreen(screen: AgentScreen) {
  useSyncExternalStore(screen.subscribe, screen.key, () => "");
  return screen.read();
}
export function useDriveNavigation(active: boolean, handle: (event: Navigation) => void) {
  const screen = useContext(WorkspaceScreen);
  const ref = useRef(handle);
  useLayoutEffect(() => {
    ref.current = handle;
  });
  useLayoutEffect(() => {
    if (active && screen) return screen.onDrive((event) => ref.current(event));
  }, [active, screen]);
}
