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
import { HistoryPanel } from "./HistoryPanel";

export type EditorProps = {
  note: Note;
  dark: boolean;
  autoFocus: boolean;
  readOnly?: boolean;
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
  const [deletedId, setDeletedId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const selected = state.notes.find((n) => n.id === selectedId) ?? null;
  useEffect(() => {
    if (initialNoteId) setSelectedId(initialNoteId);
  }, [initialNoteId]);
  useEffect(() => setHistoryOpen(false), [selectedId]);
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
      notes={state.notes}
      selectedNote={selected}
      loading={!state.ready}
      error={state.error}
      saveStatus={state.status}
      statusLabel={
        state.status === "saved" && synced ? "Синхронизировано" : undefined
      }
      onSelect={setSelectedId}
      onCreate={() => setSelectedId(repository.create())}
      onTitleChange={(id, title) => repository.update(id, { title })}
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
      renderEditor={({ dark, autoFocus }) =>
        selected
          ? renderEditor({
              note: selected,
              dark,
              autoFocus,
              onChange: (content) =>
                repository.update(selected.id, { content }),
            })
          : null
      }
    />
  );
}
