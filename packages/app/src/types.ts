import type { ReactNode } from "react";
import type { ImageSourcePropType } from "react-native";
import type { AgenticSearchControls } from "./agentic-search";

/** Only the presentation fields cross the shared UI boundary. */
export interface NoteSummary {
  id: string;
  title: string;
  preview?: string;
  updatedAt: string;
  parentId?: string | null;
  favorite?: boolean;
  dailyDate?: string | null;
}

export type SaveStatus = "saved" | "saving" | "offline" | "error";

export interface EditorRenderProps {
  noteId: string;
  dark: boolean;
  autoFocus: boolean;
  active?: boolean;
  desktop?: boolean;
}

export interface DoompileAppProps {
  notes: NoteSummary[];
  selectedNote: NoteSummary | null;
  loading?: boolean;
  error?: string | null;
  saveStatus?: SaveStatus;
  /** Set this only when the host can confirm the exact storage state. */
  statusLabel?: string;
  dark?: boolean;
  onThemeChange?: (dark: boolean) => void;
  agenticSearch?: AgenticSearchControls;
  onSelect: (id: string | null) => void;
  onCreate: (parentId?: string) => void;
  onMetadata?: (
    id: string,
    metadata: { parentId?: string | null; favorite?: boolean },
  ) => void;
  renderDaily?: (props: {
    dark: boolean;
    desktop?: boolean;
    active?: boolean;
    onOpen: (id: string) => void;
  }) => ReactNode;
  onDelete: (id: string) => void;
  onHistory?: () => void;
  renderHistory?: (props: { dark: boolean }) => ReactNode;
  renderRecording?: (props: { dark: boolean }) => ReactNode;
  onRetry?: () => void;
  onUndo?: () => void;
  canUndo?: boolean;
  brandImageSource?: ImageSourcePropType;
  renderEditor: (props: EditorRenderProps) => ReactNode;
}
