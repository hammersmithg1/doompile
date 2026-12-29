import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { JSONContent } from "@tiptap/core";
import { Appearance, AppState, Platform, type ImageSourcePropType } from "react-native";
import { dayLabel, library, sourcePath, type OpenSource } from "./library";
import { agendaIndex, eventForNote, type Event } from "./agenda";
import { SearchResults, TaskPanel, type TaskPanelMemory } from "./LibraryViews";
import { MeetingContext, MeetingSheet } from "./MeetingViews";
import { CalendarSettings, useCalendar } from "./CalendarSettings";
import { Photos } from "./photos";
import { chooseFiles, downloadFile, findFile, keepFiles } from "./files";
import type { AttachmentPlacement, LocalAttachment } from "../../editor/src/attachments";
import { activity } from "./activity";
import { TaskDocument, type CommentDraft } from "./TaskDocument";
import { MediaChecks } from "./media-checks";
import { workspaceDelivery } from "./delivery";
import { SyncProfile } from "./SyncProfile";
import { useSharedInbox } from "./useSharedInbox";
import { PhotoEditor, choosePhoto } from "./PhotoViews";
import { useAgents } from "./agent-client";
import { DoompileApp } from "./DoompileApp";
import { NotesRepository } from "./repository";
import { uuid, type Note } from "./model";
import { confirmRecoveredDrafts, DailyDrafts, DailySessionStore, draftPrefix, updateDraft } from "./drafts";
import { TaskContext, TaskSheet } from "./TaskProperties";
import { NotePropertySheet } from "./NotePropertySheet";
import { ContactSettingsRow, PeopleButton, PeopleProvider, PersonSheet, PickAndSave } from "./People";
import { isPerson } from "./person-model";
import { fieldRows, noteContext, noteRelations } from "./note-context";
import { noteProperties, type NoteProperty } from "./properties";
import { haptic } from "./Ui";
import { isTaskNote } from "./task-pages";
import { TrashButton } from "./NoteActions";
import { DailyInbox } from "./DailyInbox";
import { appColors } from "./theme";
import { dailyNoteDate, dailyBodyDocument, localDateKey, noteParentId, noteIsFavorite } from "./daily";
import { blocksFromText, noteDocument } from "../../editor/src/content";
import { HistoryPanel } from "./HistoryPanel";
import { LoginRow, PublicLinkSheet, usePublication } from "./PublicLink";
import { CloudClient, type PublishTarget } from "./cloud-client";
import { FilesPanel } from "./FilesPanel";
import type { EditorMediaAction, EditorMediaState, RecordingEnvironment } from "./recording-types";
import { useRecordings } from "./useRecordings";
import { RecordingStatus } from "./RecordingControls";
import { noteTarget, type NoteTarget } from "./note-link";
import { useMeetingAlerts } from "./useDeviceActions";
import type { InboxCommand } from "./reminders";
import { useAgenticSearch } from "./useAgenticSearch";
import type { MentionResult, NoteAction } from "../../editor/src/note-context";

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
  onCollapseDraft?: () => void;
  visibleViewport?: EditorViewport;
  previewHeight?: number;
  onChange: (content: JSONContent) => void;
  onMediaAction?: (message: EditorMediaAction) => void;
  onNoteAction?: (action: NoteAction) => void;
  mediaState?: EditorMediaState;
  getCurrentDocument?: () => { content: JSONContent; resetKey: number } | undefined;
};
function currentTab() {
  if (Platform.OS !== "web") return "";
  try {
    const key = "doompile-tab";
    const id = sessionStorage.getItem(key) || uuid();
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return uuid();
  }
}

export function Workspace({
  repository,
  renderEditor,
  brandImageSource,
  initialNoteId,
  synced = false,
  renderTransfers,
  recordingEnvironment,
}: {
  repository: NotesRepository;
  renderEditor: (props: EditorProps) => ReactNode;
  brandImageSource?: ImageSourcePropType;
  initialNoteId?: string;
  synced?: boolean;
  renderTransfers?: (props: { photos: Photos; dark: boolean; onAudioReady: () => void }) => ReactNode;
  recordingEnvironment?: RecordingEnvironment;
}) {
  const state = useSyncExternalStore(repository.subscribe, repository.getSnapshot, repository.getSnapshot);
  const agents = useAgents(repository, recordingEnvironment, state);
  const [requestedId, setSelectedId] = useState<string | null>(initialNoteId ?? null);
  const selectedId = requestedId && repository.resolvePersonId(requestedId);
  const [link, setLink] = useState<NoteTarget | null>(null);
  const [destination, setDestination] = useState<{ noteId: string; key: string; path: number[] } | null>(
    null,
  );
  const openSource =
    (open: (id: string) => void): OpenSource =>
    (id, source) => {
      // Selecting a result in the current document must also leave history.
      setHistoryOpen(false);
      const note = source && repository.getSnapshot().notes.find((item) => item.id === id);
      const path = note && source ? sourcePath(note, source) : undefined;
      setDestination(path ? { noteId: id, path, key: uuid() } : null);
      open(id);
    };
  useEffect(() => {
    if (destination && destination.noteId !== selectedId) setDestination(null);
  }, [selectedId, destination]);
  const [theme, setTheme] = useState<boolean | undefined>();
  const themeKey = "doompile:prefs:theme:" + repository.key;
  const didChoose = useRef(false);
  useEffect(() => {
    if (!synced) return;
    let active = true;
    void repository.storage
      .getItem(themeKey)
      .then((value) => {
        if (!active || didChoose.current || (value !== "light" && value !== "dark")) return;
        setTheme(value === "dark");
        if (Platform.OS !== "web") Appearance.setColorScheme(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [repository, themeKey, synced]);
  const [command, setCommand] = useState<InboxCommand | null>(null);
  const [openDue, setOpenDue] = useState(false);
  const taskView = useMemo<TaskPanelMemory>(() => ({}), [repository]);
  const dailySession = useMemo(() => new DailySessionStore(), [repository]);
  const setDailySession = dailySession.update;
  useEffect(() => {
    if (state.ready && (state.status === "saved" || state.status === "offline"))
      void confirmRecoveredDrafts(repository, dailySession);
  }, [repository, dailySession, state]);
  const drafts = useMemo(
    () => new DailyDrafts(repository.storage, draftPrefix(repository.key, currentTab())),
    [repository],
  );
  const [draftState, setDraftState] = useState<"loading" | "ready" | "error">("loading");
  const [draftError, setDraftError] = useState(false);
  const [draftAttempt, setDraftAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    drafts
      .load()
      .then((values) => {
        if (!alive) return;
        setDailySession((old) => ({
          ...old,
          ...values,
          draftVersion: (old.draftVersion ?? 0) + 1,
          taskInputs: Object.fromEntries(Object.keys(values.taskDrafts).map((day) => [day, true])),
        }));
        setDraftState("ready");
      })
      .catch(() => {
        if (alive) setDraftState("error");
      });
    return () => {
      alive = false;
    };
  }, [drafts, setDailySession, draftAttempt]);
  useEffect(() => {
    if (draftState !== "ready") return;
    let active = true;
    const save = () => {
      void drafts.save(dailySession.forStorage()).then(
        () => {
          if (active) setDraftError(false);
        },
        () => {
          if (active) setDraftError(true);
        },
      );
    };
    const stop = dailySession.subscribe(save);
    save();
    return () => {
      active = false;
      stop();
    };
  }, [drafts, draftState, dailySession]);
  const [today, setToday] = useState(localDateKey);
  const [scheduleSelected, setScheduleSelected] = useState<Note | null>(null);
  const [editing, setEditing] = useState<Event | null>(null);
  const [photoError, setPhotoError] = useState("");
  const [timelineId, setTimelineId] = useState<string>();
  const commentDrafts = useRef(new Map<string, CommentDraft>()).current;
  const [placements, setPlacements] = useState<(AttachmentPlacement & { noteId: string })[]>([]);
  const currentId = useRef(selectedId);
  useLayoutEffect(() => {
    currentId.current = selectedId;
    setTimelineId(id => id === selectedId ? id : undefined);
  }, [selectedId]);
  const index = useMemo(() => library(state.notes), [state.notes]);
  const mentionOrigin = Platform.OS === "web" && typeof window !== "undefined" ? window.location.origin
    : recordingEnvironment?.apiOrigin.replace(/\/$/, "");
  const relations = useMemo(() => noteRelations(index, mentionOrigin), [index, mentionOrigin]);
  const [adding, setAdding] = useState<{ id: string; type: "task" | "property"; field?: NoteProperty }>();
  const [personId, setPersonId] = useState<string>();
  const [mention, setMention] = useState<{ noteId: string; id: string; query: string }>();
  const [mentionResult, setMentionResult] = useState<{ noteId: string; value: MentionResult }>();
  const plans = useMemo(() => agendaIndex(state.notes), [state.notes]);
  const reminders = useMeetingAlerts(repository.storage, repository.key, synced, plans, state.ready);
  const { agenda, sync: calendar } = useCalendar(repository, dailySession, plans, state.notes, state.ready, synced);
  const photos = useMemo(
    () =>
      new Photos(
        repository.storage,
        recordingEnvironment ?? {
          apiOrigin: "",
          userId: repository.key,
          offline: true,
        },
      ),
    [repository, recordingEnvironment?.userId, recordingEnvironment?.token, recordingEnvironment?.apiOrigin, recordingEnvironment?.offline],
  );
  const attachFiles = async (noteId: string, id: string, data?: LocalAttachment[]) => {
    setPhotoError("");
    try {
      const input = data ?? await chooseFiles();
      if (!input.length) return;
      const files = await keepFiles(photos, input);
      if (currentId.current === noteId) {
        setPlacements(items => [...items, { noteId, id, files }]);
      } else if (!repository.appendAttachments(noteId, files)) {
        throw new Error();
      }
    } catch {
      setPhotoError("Не удалось прикрепить файл. Выбери до 8 файлов общим размером до 16 МБ.");
    }
  };
  const checks = useMemo(() => new MediaChecks(recordingEnvironment), [photos]);
  useSyncExternalStore(checks.subscribe, checks.snapshot, checks.snapshot);
  const shared = useSharedInbox(
    repository,
    photos,
    state.ready,
    Boolean(synced || repository.key.startsWith("doompile:v2:https://preview.invalid:share:")),
  );
  const images = useSyncExternalStore(photos.subscribe, photos.snapshot, photos.snapshot);
  const openDay = (date: string) =>
    setDailySession((old) => ({ ...old, date, days: [date], scrollOffset: 0 }));
  const summaries = useMemo(
    () =>
      state.notes.map((note) => {
        const event = eventForNote(note);
        const date =
          event && (event.repeat !== "none" || event.rootId !== note.id)
            ? dayLabel(event.date).replace(/ \d{4}$/, "")
            : null;
        return {
          id: note.id,
          updatedAt: note.updatedAt,
          createdAt: note.createdAt,
          treeOrder: note.content.attrs?.treeOrder,
          preview: note.preview,
          title: date ? date + " · " + event!.title : note.title,
          parentId: noteParentId(note),
          favorite: noteIsFavorite(note),
          dailyDate: dailyNoteDate(note),
          task: isTaskNote(note),
          taskOnly: note.content.attrs?.taskOnly === true,
          person: isPerson(note),
          sourceTask: !!note.content.attrs?.taskSourceId,
          taskSourceId: note.content.attrs?.taskSourceId,
          meeting: !!event || (note.content.attrs?.inboxOriginId === note.id &&
            note.content.content?.some(block => block.type === "meeting")),
          series: !!event && event.rootId === note.id && event.repeat !== "none",
        };
      }),
    [state.notes],
  );
  const [deleted, setDeleted] = useState<{ id: string } | null>(null);
  const onDeleted = (id: string) => setDeleted({ id });
  const archived = deleted && state.trash.find(note => note.id === deleted.id);
  const removedRows = useMemo(() => {
    if (!archived) return;
    const attrs = archived.content.attrs;
    const capture = attrs?.trashCaptureId ?? ((attrs?.trashKind === "message" || attrs?.trashKind === "fragment")
      ? archived.content.content?.[0]?.attrs?.captureId : undefined);
    return [archived.id, attrs?.trashDayId, capture].filter((id): id is string => typeof id === "string");
  }, [archived]);
  const remove = (id: string) => {
    // The confirmation belongs to the version shown when the menu opened,
    // even if another device updates this note while the sheet is visible.
    const expected = state.notes.find(note => note.id === id);
    if (!expected || !repository.trashNote(id, expected)) return false;
    const saved = repository.getSnapshot().trash.find((n) => n.id === id || n.content.attrs?.trashDayId === id);
    setSelectedId(current => current === id ? null : current);
    if (saved) onDeleted(saved.id);
  };
  const [historyOpen, setHistoryOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const editorReset = useRef(new Map<string, number>());
  const { controller: recordings, state: audio } = useRecordings(
    repository,
    recordingEnvironment,
    (id) => {
      // The transport can reopen an already-selected document from search.
      // No selected-ID change would fire in that case.
      setSearchOpen(false);
      setHistoryOpen(false);
      setDestination(null);
      setSelectedId(id);
    },
  );
  const delivery = useMemo(() => synced
    ? { checks, audio: audio.uploads, photo: images.uploads }
    : undefined, [synced, checks, audio.uploads, images.uploads]);
  useLayoutEffect(() => {
    if (delivery) delivery.checks.retain(state.notes, delivery);
  }, [delivery, state.notes]);
  const display = workspaceDelivery(state.status, delivery);
  useEffect(() => {
    if (selectedId) agents.record("editor_ready");
  }, [agents.record, selectedId]);
  useEffect(() => {
    if (audio.active) agents.record("recording");
  }, [agents.record, !!audio.active]);
  useEffect(() => {
    if (display.status === "error" && state.status === "saved") agents.record("upload_failed");
  }, [agents.record, display.status, state.status]);
  useEffect(() => {
    if (draftState === "error") agents.record("editor_error");
  }, [agents.record, draftState]);
  const [retrying, setRetrying] = useState(false);
  const retryWork = useRef<Promise<void> | null>(null);
  const retry = () => {
    if (retryWork.current) return;
    setPhotoError("");
    shared.retry();
    if (draftState === "error") {
      setDraftState("loading");
      setDraftAttempt(value => value + 1);
    }
    setRetrying(true);
    retryWork.current = Promise.allSettled([
      ...(draftError ? [drafts.save(dailySession.forStorage()).then(
        () => setDraftError(false),
        () => setDraftError(true),
      )] : []),
      checks.retry(),
      photos.sync(true),
      recordings ? recordings.retry() : repository.retry(),
    ]).then(() => {
      retryWork.current = null;
      setRetrying(false);
    });
  };
  useEffect(() => {
    if (audio.active) setDeleted(null);
  }, [audio.active?.id]);
  const agenticSearch = useAgenticSearch();
  const editorWithMedia = (props: EditorProps) => (
    <PhotoEditor
      key={props.note.id}
      store={photos}
      render={renderEditor}
      editor={{
        ...props,
        getCurrentDocument: () => {
          const resetKey = editorReset.current.get(props.note.id) ?? 0;
          if (props.readOnly) return { content: noteDocument(props.note), resetKey };
          const latest = repository.getSnapshot().notes.find((note) => note.id === props.note.id);
          if (latest)
            return { content: props.embedded ? dailyBodyDocument(latest) : noteDocument(latest), resetKey };
          return props.embedded ? { content: props.note.content, resetKey } : undefined;
        },
        mediaState: {
          ...recordings?.editorState(props.note),
          previewHeight: props.previewHeight,
          agents: !props.embedded && !props.readOnly && Boolean(props.onNoteAction),
          shortcuts: agents.shortcuts,
          ...(!props.embedded && !props.readOnly && agents.anchor?.id === props.note.id && {
            annotation: { from: agents.anchor.from, to: agents.anchor.to, text: agents.anchor.text },
          }),
          ...(!props.readOnly && !props.embedded && { mentionOrigin,
            attachments: placements.filter(item => item.noteId === props.note.id).map(({ id, files }) => ({ id, files })),
            mention: mentionResult?.noteId === props.note.id ? mentionResult.value : undefined }),
          ...(!props.embedded && { noteContext: props.readOnly
            ? { fields: fieldRows(props.note, relations.notes), children: [], backlinks: [] }
            : noteContext(props.note, relations, today) }),
          ...(!props.readOnly && !props.embedded && destination?.noteId === props.note.id
            ? { reveal: { key: destination.key, path: destination.path } }
            : {}),
        },
        ...(recordings
          ? {
              onMediaAction: (action: EditorMediaAction) => {
                void recordings.editorAction(action, props.note, props.readOnly);
              },
            }
          : {}),
      }}
    />
  );
  const selected = state.notes.find((n) => n.id === selectedId) ?? null;
  const cloud = useMemo(() => synced && recordingEnvironment && !recordingEnvironment.offline
    ? new CloudClient(recordingEnvironment) : undefined,
    [synced, recordingEnvironment?.apiOrigin, recordingEnvironment?.userId, recordingEnvironment?.token, recordingEnvironment?.offline]);
  const [share, setShare] = useState<PublishTarget>();
  const { publication, update } = usePublication(repository, cloud, selected, historyOpen);
  const publish = selected && cloud ? (version?: import("./history").NoteVersion) =>
    setShare({ kind: "note", note: version?.note ?? selected, versionId: version?.id }) : undefined;
  useEffect(() => {
    if (selectedId && selectedId === audio.recentNoteId) recordings?.viewed(selectedId);
  }, [recordings, audio.recentNoteId, selectedId]);
  useEffect(() => {
    if (initialNoteId) setSelectedId(initialNoteId);
  }, [initialNoteId]);
  useEffect(() => {
    if (selectedId && requestedId !== selectedId) setSelectedId(selectedId);
  }, [requestedId, selectedId]);
  useEffect(() => {
    if (!link || !state.ready) return;
    // A cold cache reports "saved" before the first pull. Give a private
    // link one network sync to deliver both a redirect and its target.
    const target = repository.resolvePersonId(link.id);
    if (!state.notes.some(note => note.id === target)) {
      let stale = false;
      void repository.sync().then(() => {
        if (stale) return;
        const id = repository.resolvePersonId(link.id);
        if (!repository.getSnapshot().notes.some(note => note.id === id)) setLink(null);
      });
      return () => { stale = true; };
    }
    setSearchOpen(false);
    openSource(setSelectedId)(target, link.meeting ? { meetingId: link.meeting } : undefined);
    setLink(null);
  }, [link, state.ready, state.notes, repository]);
  useEffect(() => {
    setHistoryOpen(false);
    setShare(undefined);
    setEditing(null);
    setAdding(undefined);
    setPersonId(undefined);
    setMention(undefined);
    setMentionResult(undefined);
    setScheduleSelected(null);
  }, [selectedId]);
  useEffect(() => {
    if (!deleted) return;
    // Keep only the removal identity for the row exit animation.
    const frame = requestAnimationFrame(() => setDeleted(current => current === deleted ? null : current));
    return () => cancelAnimationFrame(frame);
  }, [deleted]);
  useEffect(() => {
    void repository.load();
  }, [repository]);
  useEffect(() => {
    const refresh = (force = false) => {
      const current = localDateKey();
      if (current !== today) {
        setToday(current);
        setDailySession((old) =>
          old.date === today && !old.drafts[today] && !old.taskDrafts[today] && !old.photoDrafts[today] && !old.documents?.[today]
            ? { ...old, date: current, days: [current], scrollOffset: 0 }
            : old,
        );
      }
      void repository.sync();
      void photos.sync(force);
      void checks.retry();
    };
    void photos.sync();
    const reconnect = () => refresh(true);
    if (Platform.OS === "web") window.addEventListener("online", reconnect);
    const timer = setInterval(() => refresh(), 15000);
    const sub = AppState.addEventListener("change", (value) => {
      if (value === "active") refresh(true);
    });
    return () => {
      clearInterval(timer);
      if (Platform.OS === "web") window.removeEventListener("online", reconnect);
      sub.remove();
    };
  }, [repository, today, photos, checks, setDailySession]);
  const recordingNoteId = audio.active?.kind === "meeting" ? audio.active.noteId ?? audio.active.id : undefined;
  return (
    <PeopleProvider key={repository.key} repository={repository} notes={relations.notes}>
    <DoompileApp
      agents={agents}
      agenticSearch={agenticSearch}
      dark={theme}
      onThemeChange={(value) => {
        agents.record("theme");
        didChoose.current = true;
        setTheme(value ?? undefined);
        if (synced)
          void repository.storage
            .setItem(themeKey, value === null ? "system" : value ? "dark" : "light")
            .catch(() => {});
      }}
      notes={summaries}
      selectedNote={summaries.find((note) => note.id === selectedId) ?? null}
      publication={publication}
      onPublish={publish && (() => publish())}
      renderLogin={cloud && (({ dark }) => <LoginRow client={cloud} colors={appColors(dark)} />)}
      renderFiles={({ dark, active }) => <FilesPanel client={cloud} colors={appColors(dark)} active={active} />}
      loading={!state.ready}
      error={
        state.error ||
        shared.error ||
        photoError ||
        (draftState === "error"
          ? "Не удалось открыть черновики. Повтори загрузку, чтобы продолжить."
          : null) ||
        (draftError ? "Не удалось сохранить черновик на устройстве." : null)
      }
      saveStatus={display.status}
      statusLabel={display.label}
      onSelect={setSelectedId}
      searchOpen={searchOpen}
      setSearchOpen={setSearchOpen}
      onCreate={(parentId) => setSelectedId(repository.create(parentId))}
      activityOpen={!!timelineId && timelineId === selectedId}
      onAddToNote={timelineId ? undefined : (id, type) => setAdding({ id, type })}
      onMoveNote={(id, drop) => repository.moveNote(id, drop)}
      onMetadata={(id, metadata) => repository.updateNoteMetadata(id, metadata)}
      onMakeTask={(id) => {
        if (repository.makeTask(id)) {
          setSearchOpen(false);
          setSelectedId(id);
        }
      }}
      onDay={(date) => {
        openDay(date);
        // A notification can target today's already selected day underneath
        // a draft or a calendar that has been scrolled to another month.
        setCommand({ kind: "day", date });
      }}
      onNoteLink={url => {
        const target = noteTarget(url, recordingEnvironment?.apiOrigin ?? "");
        if (target) setLink(target);
      }}
      shortcutsReady={state.ready && draftState === "ready" && agents.shortcutsReady}
      onShortcut={(action) => {
        openDay(action.date);
        if (action.text) {
          const text = action.text;
          setDailySession((old) => {
            const rich = old.documents?.[action.date];
            if (rich) return updateDraft(old, action.date, {
              ...rich, content: [...(rich.content ?? []), ...blocksFromText("\n" + text)],
            });
            return {
              ...old,
              draftVersion: (old.draftVersion ?? 0) + 1,
              drafts: {
                ...old.drafts,
                [action.date]: [old.drafts[action.date], text].filter(Boolean).join("\n\n"),
              },
            };
          });
        }
        setCommand(action);
      }}
      renderReminders={({ dark }) => reminders(appColors(dark))}
      renderCalendarSettings={calendar ? ({ dark }) => <CalendarSettings sync={calendar} colors={appColors(dark)} /> : undefined}
      renderTransfers={renderTransfers ? ({ dark }) => renderTransfers({ photos, dark, onAudioReady: () => void recordings?.recover() }) : undefined}
      renderSearch={({ dark, ...rest }) => (
        <SearchResults
          colors={appColors(dark)}
          rows={index.rows}
          tasks={index.tasks}
          today={today}
          repository={repository}
          trash={<TrashButton colors={appColors(dark)} repository={repository} />}
          {...rest}
          onOpen={openSource(rest.onOpen)}
        />
      )}
      renderTasks={({ dark, ...rest }) => (
        <TaskPanel
          memory={taskView}
          openDue={openDue}
          clearOpenDue={() => setOpenDue(false)}
          colors={appColors(dark)}
          tasks={index.tasks}
          repository={repository}
          today={today}
          {...rest}
          onOpen={openSource(rest.onOpen)}
        />
      )}
      renderNoteContext={
        selected
          ? ({ noteId, dark, onOpen, onDay, copy }) => {
              const selected = state.notes.find(note => note.id === noteId);
              if (!selected) return null;
              const selectedTask = isTaskNote(selected) && index.tasks.find(task => task.pageId === noteId);
              return <>
              {personId === selected.id && <PersonSheet key={selected.id} note={selected} origin={mentionOrigin} copy={copy}
                recordingNoteId={recordingNoteId}
                edit={field => { setPersonId(undefined); setAdding({ id: selected.id, type: "property", field }); }}
                colors={appColors(dark)} close={() => setPersonId(undefined)} />}
              {mention?.noteId === selected.id && <PickAndSave key={mention.id} title="Упомянуть человека"
                colors={appColors(dark)} initial={mention.query} exclude={selected.id}
                close={() => {
                  setMention(undefined);
                  setMentionResult({ noteId: selected.id, value: { request: mention.id } });
                }}
                onSelect={(id, title) => setMentionResult({ noteId: selected.id,
                  value: { request: mention.id, person: { id, title } } })} />}
              {selectedTask && <TaskContext key={selectedTask.key} task={selectedTask}
                repository={repository} colors={appColors(dark)} onOpen={openSource(onOpen)} />}
              {adding?.id === selected.id && (adding.type === "property" ? (
                <NotePropertySheet note={selected} notes={relations.notes} field={adding.field}
                  colors={appColors(dark)} repository={repository} close={() => setAdding(undefined)} />
              ) : (
                <TaskSheet parentId={selected.id} repository={repository} colors={appColors(dark)}
                  close={() => setAdding(undefined)} onOpen={openSource(onOpen)} />
              ))}
              <MeetingContext
                key={"meeting-" + selected.id}
                colors={appColors(dark)}
                note={selected}
                agenda={agenda}
                repository={repository}
                onOpen={onOpen}
                onDay={onDay}
                edit={setEditing}
              />
              </>;
            }
          : undefined
      }
      onScheduleNote={selected && !eventForNote(selected) ? () => setScheduleSelected(selected) : undefined}
      renderOverlay={
        share && cloud ? ({ dark }) => (
          <PublicLinkSheet colors={appColors(dark)} client={cloud} target={share} repository={repository}
            close={() => setShare(undefined)} onChange={update} />
        ) : scheduleSelected && selected?.id === scheduleSelected.id
          ? ({ dark }) => (
              <MeetingSheet
                colors={appColors(dark)}
                date={today}
                index={agenda}
                seed={scheduleSelected.title}
                close={() => setScheduleSelected(null)}
                save={(draft) => {
                  if (!repository.schedule(draft, scheduleSelected.id, scheduleSelected)) return false;
                  setScheduleSelected(null);
                  return true;
                }}
              />
            )
          : editing
            ? ({ dark }) => (
                <MeetingSheet
                  key={editing.note.id}
                  colors={appColors(dark)}
                  date={editing.date}
                  index={agenda}
                  editSeries={
                    agenda.series.has(editing.rootId)
                      ? () => setEditing(agenda.series.get(editing.rootId)!)
                      : undefined
                  }
                  close={() => setEditing(null)}
                  event={editing}
                  unschedule={() => {
                    if (!repository.unschedule(editing.note.id, editing.note)) return false;
                    setEditing(null);
                    return true;
                  }}
                  save={(draft) => {
                    if (!repository.schedule(draft, editing.note.id, editing.note)) return false;
                    setEditing(null);
                    return true;
                  }}
                />
              )
            : undefined
      }
      onAttach={timelineId ? undefined : id => void attachFiles(id, uuid())}
      onPhoto={timelineId ? undefined : async (id) => {
        setPhotoError("");
        try {
          const data = await choosePhoto();
          if (!data) return;
          const photoId = await photos.store(data);
          if (!repository.appendPhoto(id, photoId)) throw new Error();
          await repository.flush();
          void photos.sync();
        } catch {
          setPhotoError("Не удалось добавить фото. Проверь файл и свободное место.");
        }
      }}
      renderDaily={({ dark, desktop, active, onOpen, onOpenDraft, onExpandedChange, onTasks, underlayHeader }) => (
        <DailyInbox
          underlayHeader={underlayHeader}
          delivery={delivery}
          onRetry={retry}
          onOpenDraft={onOpenDraft}
          onExpandedChange={onExpandedChange}
          onTasks={() => {
            setOpenDue(true);
            onTasks();
          }}
          command={command}
          handled={setCommand}
          store={dailySession}
          onDeleted={onDeleted}
          notes={state.notes}
          tasks={index.tasks}
          agenda={agenda}
          photos={photos}
          repository={repository}
          renderEditor={editorWithMedia}
          renderDraft={renderEditor}
          recordings={recordings}
          recordingState={audio}
          colors={appColors(dark)}
          dark={dark}
          desktop={desktop}
          active={active}
          onOpen={openSource(onOpen)}
          loading={!state.ready || draftState !== "ready"}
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
                publication={publication}
                onPublish={publish}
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
      renderTrash={({ dark }) => <TrashButton settings colors={appColors(dark)} repository={repository} />}
      onPerson={setPersonId}
      renderPeople={({ dark, onOpen }) => <PeopleButton colors={appColors(dark)} onOpen={onOpen} />}
      renderContactSettings={({ dark }) => <ContactSettingsRow colors={appColors(dark)} />}
      renderSync={({ dark, onOpen }) => (
        <SyncProfile repository={repository} context={delivery} recordings={recordings} retained={audio.retained}
          colors={appColors(dark)} onOpen={openSource(onOpen)}
          onRetry={retry} retrying={retrying} />
      )}
      onDelete={remove}
      onDeleteChecklistItem={task => {
        const id = repository.trashChecklistItem(task, state.notes);
        if (!id) return false;
        setSelectedId(current => current === id ? null : current);
        onDeleted(id);
        return true;
      }}
      onRetry={retry}
      renderRecording={({ dark }) => (
        <RecordingStatus controller={recordings} state={audio} selectedId={searchOpen || historyOpen ? null : selectedId} colors={appColors(dark)} />
      )}
      recordingNoteId={recordingNoteId}
      removedRows={removedRows}
      brandImageSource={brandImageSource}
      renderEditor={({ noteId, dark, autoFocus, active, desktop, onRelated, onChild }) => {
        // Retained desktop panes can render a note other than the selected tab.
        // Bind each editor's writes to its requested document for its lifetime.
        const note = state.notes.find((item) => item.id === noteId);
        if (!note) return null;
        const showTimeline = timelineId === note.id;
        const editor = editorWithMedia({
              note,
              dark,
              autoFocus,
              active: active && !showTimeline,
              desktop,
              onNoteAction: (command) => {
                if (command.action === "files-inserted") {
                  setPlacements(items => items.filter(item => item.noteId !== noteId || item.id !== command.id));
                  return;
                }
                if (!active || showTimeline || noteId !== selectedId) return;
                if (dailyNoteDate(note) && (command.action === "add-child" || command.action === "add-task")) return;
                switch (command.action) {
                  case "annotate": {
                    const { text, from, to } = command;
                    agents.show("new", { id: note.id, revision: note.revision, text, from, to });
                    return;
                  }
                  case "attach-files": return void attachFiles(noteId, command.id, command.files);
                  case "download": {
                    const file = findFile(note.content, command.id);
                    if (file) {
                      setPhotoError("");
                      void downloadFile(photos, file).catch(() => setPhotoError("Не удалось скачать файл. Проверь подключение."));
                    }
                    return;
                  }
                  case "add-child": return onChild();
                  case "add-task": return setAdding({ id: noteId, type: "task" });
                  case "add-property": return setAdding({ id: noteId, type: "property" });
                  case "mention": return setMention({ noteId, id: command.id, query: command.query });
                  case "edit-property":
                  case "check-property": {
                    const field = noteProperties(note).find((f) => f.id === command.id);
                    if (!field) return;
                    if (command.action === "edit-property") return setAdding({ id: noteId, type: "property", field });
                    if (field.kind === "checkbox" && field.value !== command.checked &&
                        repository.changeProperty(noteId, field, { ...field, value: command.checked })) haptic();
                    return;
                  }
                  case "open-inline":
                  case "open-activity":
                  case "open-subtask":
                  case "check-subtask": {
                    // A change can arrive just before the open command. Use the
                    // repository snapshot, not a row from the prior render.
                    const live = library(repository.getSnapshot().notes);
                    const parent = live.tasks.find(t => t.noteId === noteId && t.path && t.taskId === command.id);
                    if (!parent) return;
                    const task = command.action === "open-inline" || command.action === "open-activity" ? parent :
                      "item" in command && parent.pageId && noteRelations(live).subtasks.get(parent.pageId)?.find(t =>
                        (t.taskId ?? t.pageId) === command.item);
                    if (!task) return;
                    if (command.action === "check-subtask") {
                      if (typeof command.checked === "boolean" && task.checked !== command.checked &&
                          repository.patchTask(task, { checked: command.checked })) haptic();
                    } else {
                      const id = repository.openTask(task);
                      if (id) {
                        if (command.action === "open-activity") setTimelineId(id);
                        onRelated(id);
                      }
                    }
                    return;
                  }
                  case "check-task": {
                    if (!relations.incoming.get(noteId)?.has(command.id)) return;
                    const task = relations.pages.get(command.id);
                    if (task && task.checked !== command.checked && repository.patchTask(task, { checked: command.checked })) haptic();
                    return;
                  }
                  case "open":
                    if (relations.notes.has(command.id) && (noteParentId(note) === command.id ||
                        relations.incoming.get(noteId)?.has(command.id) ||
                        relations.incoming.get(command.id)?.has(noteId) ||
                        noteProperties(note).some((f) => f.kind === "note" && f.value === command.id)))
                      onRelated(command.id);
                }
              },
              onChange: (content) => repository.update(noteId, { content }),
            });
        return (
          <TaskDocument
            note={note}
            available={isTaskNote(note) || !!activity(note.content).length}
            timeline={showTimeline}
            showTimeline={open => setTimelineId(open ? note.id : undefined)}
            drafts={commentDrafts}
            colors={appColors(dark)}
            photos={photos}
            repository={repository}
            active={!!active}
          >
            {editor}
          </TaskDocument>
        );
      }}
    />
    </PeopleProvider>
  );
}
