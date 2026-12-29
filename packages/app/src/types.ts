import type { NoteCommands } from "./NoteActions";
import type { InboxCommand } from "./reminders";
import type { ReactNode } from "react";
import type { ImageSourcePropType } from "react-native";
import type { AgenticSearchControls } from "./agentic-search";

/** Only the presentation fields cross the shared UI boundary. */
export interface NoteSummary {
  id: string;
  title: string;
  preview?: string;
  updatedAt: string;
  createdAt?: string;
  treeOrder?: number;
  parentId?: string | null;
  favorite?: boolean;
  dailyDate?: string | null;
  task?: boolean;
  taskOnly?: boolean;
  sourceTask?: boolean;
  taskSourceId?: string | null;
  meeting?: boolean;
  series?: boolean;
  person?: boolean;
}

export type SaveStatus = "saved" | "saving" | "offline" | "error";

export interface EditorRenderProps {
  noteId: string;
  onRelated: (id: string) => void;
  onChild: () => void;
  dark: boolean;
  autoFocus: boolean;
  active?: boolean;
  desktop?: boolean;
}

export interface DoompileAppProps {
  notes: NoteSummary[];
  selectedNote: NoteSummary | null;
  searchOpen: boolean;
  setSearchOpen: (open: boolean) => void;
  loading?: boolean;
  error?: string | null;
  saveStatus?: SaveStatus;
  /** Set this only when the host can confirm the exact storage state. */
  statusLabel?: string;
  dark?: boolean;
  onThemeChange?: (dark: boolean | null) => void;
  onShortcut?: (action:InboxCommand)=>void;
  shortcutsReady?:boolean;
  onNoteLink?: (url: string) => void;
  renderReminders?: (props:{dark:boolean})=>ReactNode;
  renderCalendarSettings?: (props: { dark: boolean }) => ReactNode;
  renderContactSettings?: (props: { dark: boolean }) => ReactNode;
  renderPeople?: (props: { dark: boolean; onOpen: (id: string) => void }) => ReactNode;
  onPerson?: (id: string) => void;
  agenticSearch?: AgenticSearchControls;
  agents?: import("./agent-client").AgentControls;
  onSelect: (id: string | null) => void;
  onCreate: (parentId?: string) => void;
  onMoveNote?: import("./note-order").MoveNote;
  onMetadata?: (
    id: string,
    metadata: { parentId?: string | null; favorite?: boolean },
  ) => void;
  renderDaily?: (props: {
    underlayHeader?: ReactNode;
    onTasks: () => void;
    onOpenDraft: (id: string) => void;
    onExpandedChange: (expanded: boolean) => void;
    dark: boolean;
    desktop?: boolean;
    active?: boolean;
    onOpen: (id: string) => void;
  }) => ReactNode;
  renderTasks?: (props: { dark: boolean; active: boolean; onOpen: (id: string) => void }) => ReactNode;
  renderSearch?: (props: { dark: boolean; query: string; browse?: boolean; commands?: NoteCommands; onOpen: (id: string) => void; onCreate?: () => void }) => ReactNode;
  renderNoteContext?: (props: { noteId: string; dark: boolean; onOpen: (id: string) => void; onDay: (date: string) => void; copy: (id: string) => void }) => ReactNode;
  renderOverlay?: (props: { dark: boolean }) => ReactNode;
  renderFiles?: (props: { dark: boolean; active: boolean }) => ReactNode;
  renderLogin?: (props: { dark: boolean }) => ReactNode;
  publication?: import("./sharing").Publication;
  onPublish?: () => void;
  renderTransfers?: (props: { dark: boolean }) => ReactNode;
  onPhoto?: (id: string) => void;
  onAttach?: (id: string) => void;
  activityOpen?: boolean;
  onScheduleNote?:()=>void;
  onDay?: (date: string) => void;
  onDelete: (id: string) => void | boolean;
  onDeleteChecklistItem: (task: import("./library").Task) => boolean;
  onMakeTask?: (id: string) => void;
  onAddToNote?: (id: string, type: "task" | "property") => void;
  renderTrash?: (props: { dark: boolean }) => ReactNode;
  renderSync?: (props: { dark: boolean; onOpen: (id: string) => void }) => ReactNode;
  onHistory?: () => void;
  renderHistory?: (props: { dark: boolean }) => ReactNode;
  renderRecording?: (props: { dark: boolean }) => ReactNode;
  onRetry?: () => void;
  recordingNoteId?: string;
  removedRows?: readonly string[];
  brandImageSource?: ImageSourcePropType;
  renderEditor: (props: EditorRenderProps) => ReactNode;
}
