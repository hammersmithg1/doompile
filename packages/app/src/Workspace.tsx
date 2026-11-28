import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { JSONContent } from "@tiptap/core";
import type { ImageSourcePropType } from "react-native";
import { DoompileApp } from "./DoompileApp";
import { NotesRepository } from "./repository";
import type { Note } from "./model";
import { DailyInbox, initialDailySession } from "./DailyInbox";
import { appColors } from "./theme";
import { dailyNoteDate, noteParentId, noteIsFavorite } from "./daily";
import { HistoryPanel } from "./HistoryPanel";

export type EditorCaret = {
  focused: boolean;
  top: number;
  bottom: number;
  menuTop?: number;
  menuBottom?: number;
  reveal?: boolean;
};
export type EditorViewport = { top: number; height: number };
export type EditorProps = {
  note: Note;
  dark: boolean;
  autoFocus: boolean;
  active?: boolean;
  desktop?: boolean;
  readOnly?: boolean;
  embedded?: boolean;
  placeholder?: string;
  onScrollAttempt?: (deltaY: number) => void;
  onCaretChange?: (caret: EditorCaret) => void;
  visibleViewport?: EditorViewport;
  onChange: (content: JSONContent) => void;
};
export function Workspace({
  repository,
  renderEditor,
  brandImageSource,
  initialNoteId,
  synced = false,
}: {
  repository: NotesRepository;
  renderEditor: (props: EditorProps) => ReactNode;
  brandImageSource?: ImageSourcePropType;
  initialNoteId?: string;
  synced?: boolean;
}) {
  const state = useSyncExternalStore(
    repository.subscribe,
    repository.getSnapshot,
    repository.getSnapshot,
  );
  const [selectedId, setSelectedId] = useState<string | null>(
    initialNoteId ?? null,
  );
  const [dailySession, setDailySession] = useState(initialDailySession);
  const [deletedId, setDeletedId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const selected = state.notes.find((n) => n.id === selectedId) ?? null;
  useEffect(() => {
    if (initialNoteId) setSelectedId(initialNoteId);
  }, [initialNoteId]);
  useEffect(() => setHistoryOpen(false), [selectedId]);
  useEffect(() => {
    if (deletedId && state.notes.some((note) => note.id === deletedId))
      setDeletedId(null);
  }, [deletedId, state.notes]);
  useEffect(() => {
    void repository.load();
  }, [repository]);
  useEffect(() => {
    const timer = setInterval(() => {
      void repository.sync();
    }, 15000);
    return () => clearInterval(timer);
  }, [repository]);
  return (
    <DoompileApp
      notes={state.notes.map((note) => ({
        ...note,
        parentId: noteParentId(note),
        favorite: noteIsFavorite(note),
        dailyDate: dailyNoteDate(note),
      }))}
      selectedNote={
        selected
          ? {
              ...selected,
              parentId: noteParentId(selected),
              favorite: noteIsFavorite(selected),
              dailyDate: dailyNoteDate(selected),
            }
          : null
      }
      loading={!state.ready}
      error={state.error}
      saveStatus={state.status}
      statusLabel={
        state.status === "saved" && synced ? "Синхронизировано" : undefined
      }
      onSelect={setSelectedId}
      onCreate={(parentId) => setSelectedId(repository.create(parentId))}
      onMetadata={(id, metadata) => repository.updateNoteMetadata(id, metadata)}
      renderDaily={({ dark, desktop, active, onOpen }) => (
        <DailyInbox
          session={dailySession}
          setSession={setDailySession}
          notes={state.notes}
          repository={repository}
          renderEditor={renderEditor}
          colors={appColors(dark)}
          dark={dark}
          desktop={desktop}
          active={active}
          onOpen={onOpen}
          loading={!state.ready}
        />
      )}
      onHistory={() => setHistoryOpen(true)}
      renderHistory={
        historyOpen && selected
          ? ({ dark }) => (
              <HistoryPanel
                key={selected.id}
                repository={repository}
                current={selected}
                dark={dark}
                renderEditor={renderEditor}
                onClose={() => setHistoryOpen(false)}
                onRestore={(version) => {
                  repository.restoreVersion(selected.id, version);
                  setHistoryOpen(false);
                }}
              />
            )
          : undefined
      }
      onDelete={(id) => {
        repository.remove(id);
        setSelectedId(null);
        setDeletedId(id);
      }}
      onRetry={() => {
        void repository.retry().catch(() => {});
      }}
      canUndo={Boolean(deletedId)}
      onUndo={() => {
        if (deletedId) {
          repository.restore(deletedId);
          setSelectedId(deletedId);
          setDeletedId(null);
        }
      }}
      brandImageSource={brandImageSource}
      renderEditor={({ noteId, dark, autoFocus, active, desktop }) => {
        // Retained desktop panes can render a note other than the selected tab.
        // Bind each editor's writes to its requested document for its lifetime.
        const note = state.notes.find((item) => item.id === noteId);
        return note
          ? renderEditor({
              note,
              dark,
              autoFocus,
              active,
              desktop,
              onChange: (content) => repository.update(noteId, { content }),
            })
          : null;
      }}
    />
  );
}
