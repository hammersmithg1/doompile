import {
  useEffect,
  useRef,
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
import { dailyNoteDate, dailyBodyDocument, noteParentId, noteIsFavorite } from "./daily";
import { noteDocument } from '../../editor/src/content';
import { HistoryPanel } from "./HistoryPanel";
import type { EditorMediaAction, EditorMediaState, RecordingEnvironment } from './recording-types';
import { useRecordings } from './useRecordings';
import { RecordingStatus } from './RecordingControls';
import { useAgenticSearch } from './useAgenticSearch';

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
  onMediaAction?: (message: EditorMediaAction) => void;
  mediaState?: EditorMediaState;
  getCurrentDocument?: () => { content: JSONContent; resetKey: number } | undefined;
};
export function Workspace({
  repository,
  renderEditor,
  brandImageSource,
  initialNoteId,
  synced = false,
  recordingEnvironment,
}: {
  repository: NotesRepository;
  renderEditor: (props: EditorProps) => ReactNode;
  brandImageSource?: ImageSourcePropType;
  initialNoteId?: string;
  synced?: boolean;
  recordingEnvironment?: RecordingEnvironment;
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
  const editorReset = useRef(new Map<string, number>());
  const { controller: recordings, state: audio } = useRecordings(repository, recordingEnvironment, setSelectedId);
  const agenticSearch = useAgenticSearch();
  const editorWithMedia = (props: EditorProps) => renderEditor({
    ...props,
    getCurrentDocument: () => {
      const resetKey = editorReset.current.get(props.note.id) ?? 0;
      if (props.readOnly) return { content: noteDocument(props.note), resetKey };
      const latest = repository.getSnapshot().notes.find(note => note.id === props.note.id);
      if (latest) return { content: props.embedded ? dailyBodyDocument(latest) : noteDocument(latest), resetKey };
      return props.embedded ? { content: props.note.content, resetKey } : undefined;
    },
    ...(recordings ? { mediaState: recordings.editorState(props.note), onMediaAction: (action: EditorMediaAction) => { void recordings.editorAction(action, props.note, props.readOnly); } } : {}),
  });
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
      agenticSearch={agenticSearch}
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
        state.status === 'saved' && synced ? audio.pendingUploads > 0 ? 'Есть аудио только на устройстве' : 'Синхронизировано' : undefined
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
          renderEditor={editorWithMedia}
          recordings={recordings}
          recordingState={audio}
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
                renderEditor={editorWithMedia}
                onClose={() => setHistoryOpen(false)}
                onRestore={(version) => {
                  editorReset.current.set(selected.id, (editorReset.current.get(selected.id) ?? 0) + 1);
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
        if (recordings) void recordings.retry();
        else void repository.retry().catch(() => {});
      }}
      renderRecording={({ dark }) => <RecordingStatus controller={recordings} state={audio} colors={appColors(dark)} />}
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
          ? editorWithMedia({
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
