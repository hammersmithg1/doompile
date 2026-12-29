import { useLayoutEffect, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import {
  Animated,
  Appearance,
  ActivityIndicator,
  Keyboard,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { appColors, useAppColorScheme, type AppColors } from "./theme";
import { useDeviceActions, WorkspaceShortcut } from "./useDeviceActions";
import { localDateKey, validDateKey } from "./daily";
import { WorkspaceScreen, useWorkspaceView } from "./agent-screen";
import { AgentButton } from "./AgentIdentity";
import { AgentPanel } from "./AgentPanel";
import { SettingsPage, type SettingsSection } from "./SettingsPage";
import { ConfirmNoteDeletion, type NoteCommands } from "./NoteActions";
import { PrepareTaskDeletion } from "./PlanActions";
import { SwipeGroup, SwipeScrollView } from "./SwipeActions";
import { CollapsingRows, RemovedRows } from "./CollapsingRows";
import { Pressable, DesktopMode, DismissPopover, dismissArea, Icon, IconButton, useDesktop, useHover, useListAction, webA11y } from "./Ui";
import type { DoompileAppProps, NoteSummary, SaveStatus } from "./types";
import { emptyTrail, previousDocument, visitDocument, type AppPage } from "./navigation";
import { BackLayer } from "./BackLayer";
import { DesktopShell } from "./DesktopShell";
import { NewTabPage, newTab } from "./NewTabPage";
import { MobileNavigation } from "./MobileNavigation";
import { MobilePageTransition } from "./MobilePageTransition";
import { dayLabel, type Task } from "./library";
import { useNoteRows } from "./NoteRows";
import { MoveNoteSheet, useCopyNoteLink } from "./NoteTools";
import type { NoteDrop } from "./note-order";
import { Choice, SheetHost } from "./Controls";
import { newerVersions } from "./sharing";

const title = (note: NoteSummary) => note.dailyDate ? dayLabel(note.dailyDate) : note.title.trim() || "Без названия";
function statusText(status?: SaveStatus, label?: string) {
  return (
    label ??
    (status === "saving"
      ? "Сохраняем…"
      : status === "saved"
        ? "Сохранено на устройстве"
        : status === "offline"
          ? "Сохранено на устройстве · ожидает отправки"
          : status === "error"
            ? "Не удалось сохранить"
            : "")
  );
}
function Status({
  status,
  label,
  colors,
  compact = false,
  testID = "save-status",
}: {
  status?: SaveStatus;
  label?: string;
  colors: AppColors;
  compact?: boolean;
  testID?: string;
}) {
  const text = statusText(status, label);
  const pending = status === "saving" || status === "offline";
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (!pending) {
      setDelayed(false);
      return;
    }
    const timer = setTimeout(() => setDelayed(true), 3500);
    return () => clearTimeout(timer);
  }, [pending]);
  const visible = !compact || status === "error" || (pending && delayed);
  return (
    <View
      testID={testID}
      accessible
      accessibilityLabel={text}
      accessibilityLiveRegion={visible ? "polite" : "none"}
      style={[s.status, compact && { width: 20, height: 24, justifyContent: "center" }]}
    >
      {visible && (status === "saving" ? (
        <ActivityIndicator size="small" color={colors.muted} />
      ) : (
        <Icon
          name={status === "saved" ? "circle-check" : status === "error" ? "circle-alert" : "cloud-upload"}
          color={status === "error" ? colors.danger : colors.muted}
          size={compact ? 17 : 15}
        />
      ))}
      {!compact && (
        <Text
          numberOfLines={2}
          style={{
            color: status === "error" ? colors.danger : colors.muted,
            fontSize: 12,
            lineHeight: 17,
          }}
        >
          {text}
        </Text>
      )}
    </View>
  );
}
function Notes({
  commands,
  props,
  colors,
  closed,
  setClosed,
  expanded,
  setExpanded,
}: {
  props: DoompileAppProps;
  commands: NoteCommands;
  colors: AppColors;
  closed: Set<string>;
  setClosed: Dispatch<SetStateAction<Set<string>>>;
  expanded: Map<string, boolean>;
  setExpanded: Dispatch<SetStateAction<Map<string, boolean>>>;
}) {
  const toggle = (key: string, setter: typeof setClosed) =>
    setter((old) => {
      const value = new Set(old);
      value.has(key) ? value.delete(key) : value.add(key);
      return value;
    });
  const { entries, ordinary, favorites, surface, root, row, error } = useNoteRows({
    notes: props.notes, colors, commands, select: props.onSelect, expansion: expanded,
    toggle: (id, value) => setExpanded(old => new Map(old).set(id, value)),
  });
  const [limit, setLimit] = useState(60);
  const viewport = useWindowDimensions();
  const inset = viewport.width < 400 * Math.max(viewport.fontScale, 1) ? 12 : 17;
  const sections = [
    { id: "favorites", label: "Избранное", notes: favorites },
    { id: "recent", label: "Недавние", notes: ordinary.filter(note => !note.favorite).slice(0, 3) },
    { id: "all", label: "Мои заметки", notes: entries.map((entry) => entry.note) },
  ].filter(
    (section) =>
      section.id === "all" || (section.notes.length > 0 && (section.id !== "recent" || ordinary.length > 5)),
  );
  useWorkspaceView("notes", () => ({
    rows: [
      ...new Set(
        sections
          .filter((item) => !closed.has(item.id))
          .flatMap((item) => item.notes.slice(0, limit).map((n) => n.id)),
      ),
    ].slice(0, 120),
  }));
  const empty = props.loading || ordinary.length === 0;
  // Each pair is a sticky heading and a group of rows. With Files enabled
  // the create button lives above the list, in the library selector.
  const headings = empty ? [] : sections.map((_, index) => 2 * index);
  return (
    <View style={s.notesPage}>
      {error}
      <View style={{ flex: 1, minHeight: 0, marginTop: 8 }} ref={surface.view} collapsable={false}>
      <SwipeScrollView ref={surface.scroll} {...surface.scrollProps} testID="note-list"
        stickyHeaderIndices={headings} contentContainerStyle={s.noteContent}>
        {empty ? (
          <View>
            <Text accessibilityRole="header" style={{ lineHeight: 44, color: colors.text, fontSize: 17, fontWeight: "600", marginRight: props.renderFiles ? 0 : 52 }}>
              Мои заметки
            </Text>
            {props.loading ? (
              <Text style={{ color: colors.muted }}>Загружаем заметки…</Text>
            ) : (
              <View style={s.empty}>
                <Icon name="file" size={36} color={colors.muted} />
                <Text style={[s.emptyTitle, { color: colors.text }]}>Здесь будут твои заметки</Text>
                <Text style={[s.emptyBody, { color: colors.muted }]}>Нажми «+» вверху, чтобы создать заметку.</Text>
              </View>
            )}
          </View>
        ) : (
          sections.flatMap(section => [
            <View key={section.id + "-heading"} style={{ backgroundColor: colors.background, paddingRight: props.renderFiles ? 0 : 52 }}>
              <Pressable
                {...(section.id === "all" ? root : {})}
                accessibilityRole="button"
                accessibilityLabel={section.label}
                accessibilityState={{ expanded: !closed.has(section.id) }}
                {...webA11y({ expanded: !closed.has(section.id) })}
                onPress={() => toggle(section.id, setClosed)}
                style={[s.sectionLabel, section.id === "all" && root.style]}
              >
                <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={.85}
                  style={{ color: colors.text, fontSize: 17, fontWeight: "600", flexShrink: 1 }}>{section.label}</Text>
                <Icon
                  name="chevron-right"
                  color={colors.muted}
                  size={16}
                  rotate={closed.has(section.id) ? 0 : 90}
                />
              </Pressable>
            </View>,
            <View key={section.id} style={!closed.has(section.id) && s.noteSection}>
              {!closed.has(section.id) &&
                (section.notes.length ? (
                  <>
                    <CollapsingRows>{section.notes
                      .slice(0, limit)
                      .map((n, i) =>
                        row(n, section.id === "all" ? entries[i].depth : 0, section.id as "all" | "favorites" | "recent"),
                      )}</CollapsingRows>
                    {section.notes.length > limit && (
                      <Choice colors={colors} label="Показать ещё" onPress={() => setLimit((n) => n + 60)} />
                    )}
                  </>
                ) : (
                  <Text style={[s.favoritesEmpty, { color: colors.muted }]}>
                    Избранные заметки появятся здесь
                  </Text>
                ))}
            </View>,
          ])
        )}
        {props.saveStatus === "offline" && (
          <Text style={[s.offline, { color: colors.muted }]}>{statusText(props.saveStatus, props.statusLabel)}</Text>
        )}
      </SwipeScrollView>
      {!props.renderFiles && <IconButton name="plus" label="Новая заметка" testID="create-note" colors={colors}
        disabled={props.loading} onPress={() => props.onCreate()} iconColor={colors.onLime}
        style={{ position: "absolute", right: inset, top: 0, backgroundColor: colors.lime }} />}
      {surface.overlay}
      </View>
    </View>
  );
}
export function DoompileApp(props: DoompileAppProps) {
  const system = useAppColorScheme();
  const [override, setOverride] = useState<boolean | null>(null);
  const dark = props.dark ?? override ?? system === "dark";
  const colors = appColors(dark);
  // AppKit may initially report the monitor size. Measure the whole Fabric
  // root, so the sidebar and the agent panel change width in one render.
  const viewport = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  const width = Platform.OS === "macos" && measured ? measured : viewport.width;
  const desktop = Platform.OS === "macos" || (Platform.OS === "web" && width >= 900);
  const [page, setPage] = useState<AppPage>("daily");
  const [settingsSection, setSettingsSection] = useState<SettingsSection>();
  const [menu, setMenu] = useState<false | { requestDelete: () => void; add?: boolean }>(false);
  const [menuViewport, setMenuViewport] = useState<number>();
  const ios = Platform.OS === "ios";
  const [trail, setTrail] = useState(emptyTrail);
  const [deletion, setDeletion] = useState<{ note: NoteSummary; sourceId?: string; remove: DoompileAppProps["onDelete"] }>();
  const [move, setMove] = useState<string | false>(false);
  const { copy, receipt } = useCopyNoteLink(colors);
  const [fresh, setFresh] = useState(false);
  const [expandedDraft, setExpandedDraft] = useState(false);
  const { searchOpen, setSearchOpen } = props;
  const [searchQuery, setSearchQuery] = useState("");
  useEffect(() => {
    if (desktop && !searchOpen) setSearchQuery("");
  }, [desktop, searchOpen]);
  const dismissPopover = useRef<(() => void) | undefined>(undefined);
  const dismissSheet = useRef<(() => void) | undefined>(undefined);
  const toggleSidebar = useRef<(() => void) | undefined>(undefined);
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [closedSections, setClosedSections] = useState<Set<string>>(new Set());
  const [expandedNotes, setExpandedNotes] = useState<Map<string, boolean>>(new Map());
  const routeSelect = useRef(props.onSelect);
  const selected = props.selectedNote;
  const path = visitDocument(trail, desktop ? undefined : selected?.id, ios && searchOpen);
  if (path !== trail) setTrail(path);
  const previous = previousDocument(path, props.notes);
  const showingSearch = searchOpen || path.search;
  // undefined means closed, null means the section that opened the page.
  const [returnTab, setReturnTab] = useState<string | null>();
  const starting = desktop && !selected && returnTab !== undefined;
  useEffect(() => {
    if (selected || !desktop) setReturnTab(undefined);
  }, [desktop, selected?.id]);

  useEffect(() => {
    routeSelect.current = props.onSelect;
  }, [props.onSelect]);
  useEffect(() => {
    setMenu(false);
    setMove(false);
  }, [selected?.id, desktop]);
  useEffect(() => {
    const known = new Set(props.notes.map((note) => note.id));
    setOpenIds((before) => {
      const next = before.filter((id) => known.has(id));
      if (selected && !next.includes(selected.id)) next.push(selected.id);
      return next.length === before.length && next.every((id, index) => id === before[index]) ? before : next;
    });
  }, [props.notes, selected?.id]);

  const changeTheme = (value: boolean | null) => {
    setOverride(value);
    if (Platform.OS !== "web") {
      Appearance.setColorScheme(value === null ? "unspecified" : value ? "dark" : "light");
    }
    props.onThemeChange?.(value);
  };
  const changePage = (next: AppPage) => {
    setReturnTab(undefined);
    Keyboard.dismiss();
    props.onSelect(null);
    setPage(next);
    setSettingsSection(undefined);
    setMenu(false);
    setMove(false);
    setFresh(false);
    setSearchOpen(false);
  };
  useEffect(() => {
    if (!props.agenticSearch) return;
    const openAgenticSearch = (url: string | null) => {
      if (url !== "doompile://settings/agentic-search") return;
      Keyboard.dismiss();
      routeSelect.current(null);
      setReturnTab(undefined);
      setPage("profile");
      setSettingsSection("safari");
      setMenu(false);
      setMove(false);
      setFresh(false);
      setSearchOpen(false);
    };
    void Linking.getInitialURL()
      .then(openAgenticSearch)
      .catch(() => {});
    const subscription = Linking.addEventListener("url", ({ url }) => openAgenticSearch(url));
    return () => subscription.remove();
  }, []);
  const select = (id: string | null, followLink = false) => {
    if (id === newTab.noteId) return;
    // The compact website stacks only links inside the editor. A direct
    // switch (e.g. the next meeting in a series) returns to its section.
    if (!ios && !followLink) setTrail(emptyTrail);
    setReturnTab(undefined);
    Keyboard.dismiss();
    setFresh(false);
    setMenu(false);
    setSearchOpen(false);
    props.onSelect(id);
  };
  const startTab = () => {
    if (!desktop || props.loading) return;
    if (!starting) setReturnTab(selected?.id ?? null);
    Keyboard.dismiss();
    setSearchOpen(false);
    setMenu(false);
    setFresh(false);
    props.onSelect(null);
  };
  const create = (parentId?: string, followLink = false) => {
    if (!ios && !followLink) setTrail(emptyTrail);
    setReturnTab(undefined);
    setFresh(true);
    setSearchOpen(false);
    setMenu(false);
    props.onCreate(parentId);
  };
  const follow = (id?: string) => {
    if (!selected) return;
    if (id) select(id, true);
    else create(selected.id, true);
  };
  const goBack = () => {
    if (previous) return select(previous.id, true);
    if (path.search) {
      select(null);
      setSearchOpen(true);
      return;
    }
    changePage(page);
  };
  const visibleIds = [...new Set([...openIds, ...(selected ? [selected.id] : [])])];
  const openNotes = visibleIds.flatMap((id) => {
    const note = props.notes.find((item) => item.id === id) ?? (selected?.id === id ? selected : null);
    return note ? [note] : [];
  });
  const closeDocument = (id: string) => {
    if (id === newTab.noteId) {
      select(returnTab && visibleIds.includes(returnTab) ? returnTab : null);
      return;
    }
    const index = visibleIds.indexOf(id);
    const remaining = visibleIds.filter((value) => value !== id);
    setOpenIds(remaining);
    if (selected?.id === id) {
      const next = remaining[Math.min(Math.max(0, index), remaining.length - 1)];
      if (next) select(next);
      else changePage(page);
    }
  };
  const prepareDelete = useListAction((id: string) => {
    const note = props.notes.find(item => item.id === id);
    const remove = props.onDelete;
    return () => {
      Keyboard.dismiss();
      setMenu(false);
      if (note) setDeletion({ note, remove });
    };
  });
  const prepareTaskDelete = useListAction((task: Task) => {
    if (!task.path) return prepareDelete(task.noteId);
    const remove = props.onDeleteChecklistItem;
    const source = props.notes.find(item => item.id === task.noteId);
    return () => {
      Keyboard.dismiss();
      if (source) setDeletion({
        note: { id: task.pageId ?? task.key, title: task.text, updatedAt: source.updatedAt, task: true },
        sourceId: task.noteId,
        remove: () => remove(task),
      });
    };
  });
  const recordingTarget = !!deletion && !!props.recordingNoteId &&
    (props.recordingNoteId === deletion.note.id || props.recordingNoteId === deletion.sourceId);
  const confirmDelete = () => {
    if (!deletion) return false;
    const id = deletion.note.id;
    const index = visibleIds.indexOf(id);
    const remaining = visibleIds.filter((value) => value !== id);
    if (recordingTarget || deletion.remove(id) === false) return false;
    setDeletion(undefined);
    setOpenIds(remaining);
    setMenu(false);
    if (desktop && !searchOpen && selected?.id === id) {
      const next = remaining[Math.min(Math.max(0, index), remaining.length - 1)];
      if (next) select(next);
      else changePage(page);
    }
    return true;
  };
  const openSearch = () => {
    setMenu(false);
    setSearchOpen(true);
  };
  const closeSearch = () => {
    Keyboard.dismiss();
    setSearchOpen(false);
  };
  const escape = useListAction(() => {
    if (dismissSheet.current) dismissSheet.current();
    else if (menu) setMenu(false);
    else if (move) setMove(false);
    else if (props.agents?.panel) props.agents.close();
    else if (searchOpen) closeSearch();
    else if (starting) closeDocument(newTab.noteId);
    else if (dismissPopover.current) dismissPopover.current();
    else if (page === "profile" && !selected) setSettingsSection(undefined);
  });
  useEffect(() => {
    if (!desktop || Platform.OS !== "web") return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !dismissSheet.current) escape();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [desktop, escape]);
  const deviceAction = useListAction((action: string, text?: string) => {
    if (desktop && !action.includes(":")) {
      if (action === "escape") return escape();
      if (dismissSheet.current || deletion) return;
      // Capture and Find both fold a local draft without filing or sending it.
      if (expandedDraft && action !== "capture" && action !== "search") return;
      if (action === "sidebar") return toggleSidebar.current?.();
      if (action === "daily" || action === "notes" || action === "tasks" || action === "profile")
        return changePage(action);
      if (action === "new-note") {
        startTab();
        return;
      }
      if (action === "close-tab") {
        if (searchOpen) closeSearch();
        else if (starting) closeDocument(newTab.noteId);
        else if (selected) closeDocument(selected.id);
        return;
      }
      if (action === "previous-tab" || action === "next-tab") {
        const tabs = [null, ...openNotes.map(note => note.id)];
        const at = starting ? (action === "next-tab" ? -1 : 0) : Math.max(0, tabs.indexOf(selected?.id ?? null));
        const id = tabs[(at + tabs.length + (action === "next-tab" ? 1 : -1)) % tabs.length];
        return id ? select(id) : changePage(page);
      }
    }
    if (action === "search") {
      openSearch();
      return;
    }
    if (action.startsWith("link:")) {
      props.onNoteLink?.(action.slice(5));
      return;
    }
    if (action.startsWith("day:")) {
      const date = action.slice(4);
      if (validDateKey(date)) {
        props.onDay?.(date);
        changePage("daily");
      }
    } else if (action === "capture" || action === "meeting" || action === "photo") {
      const date = localDateKey();
      changePage("daily");
      props.onShortcut?.({ kind: action, date, text });
    }
  });
  const { agents } = props;
  const pinned = desktop && width >= 940;
  const panelWidth = pinned ? Math.min(436, Math.max(358, Math.round(width * .32))) : 0;
  useLayoutEffect(() => {
    if (!agents) return;
    agents.workspace.base = () => {
      const today = localDateKey();
      const search = searchOpen || (!selected && showingSearch);
      const foreground = search
        ? "search"
        : selected
          ? props.renderHistory
            ? "history"
            : props.activityOpen
              ? "activity"
              : "note"
          : starting
            ? "start"
            : page;
      return {
        page: foreground,
        date: today,
        today,
        note: !search ? selected?.id : undefined,
        tabs: (desktop ? visibleIds : selected ? [selected.id] : []).slice(0, 120),
        ...(foreground === "search" && { query: searchQuery.slice(0, 160) }),
        ...(foreground === "profile" && {
          section: settingsSection,
          dark,
          theme: props.dark == null && override == null ? "system" : dark ? "dark" : "light",
          keys: agents.shortcuts,
        }),
        ...(foreground === "start" && { rows: props.notes.slice(0, 12).map((n) => n.id) }),
      };
    };
    agents.workspace.publish();
    agents.handle.current = cmd => {
      if (cmd.action === "theme") {
        changeTheme(cmd.value === "system" ? null : cmd.value === "dark");
        return true;
      }
      if (cmd.action !== "open" || dismissSheet.current || deletion || expandedDraft) return false;
      if (cmd.noteId) select(cmd.noteId);
      else if (cmd.page === "daily" && cmd.date && validDateKey(cmd.date)) deviceAction("day:" + cmd.date);
      else if (cmd.page === "search") openSearch();
      else if (cmd.page === "files" && props.renderFiles) {
        agents.workspace.drive({ folder: cmd.folderId ?? null });
        changePage("files");
      } else if (cmd.page === "profile") {
        changePage("profile");
        setSettingsSection(cmd.section);
      } else if (cmd.page === "daily" || cmd.page === "tasks" || cmd.page === "notes") changePage(cmd.page);
      else return false;
      if (!pinned) agents.close();
      return true;
    };
    return () => {
      agents.handle.current = () => false;
      agents.workspace.base = undefined;
    };
  });
  const capturePrompt = useDeviceActions(Boolean(props.shortcutsReady), deviceAction, agents?.shortcuts);
  const pinRow = useListAction((id: string, favorite: boolean) => props.onMetadata?.(id, { favorite }));
  const child = useListAction((id: string) => create(id));
  const makeTask = useListAction((id: string) => props.onMakeTask?.(id));
  const place = useListAction((id: string, drop: NoteDrop) => props.onMoveNote?.(id, drop) ?? false);
  const commands: NoteCommands = useMemo(() => ({
    copy, move: props.onMoveNote ? setMove : undefined, place: props.onMoveNote ? place : undefined,
    prepareDelete, pin: pinRow, child, asTask: props.onMakeTask ? makeTask : undefined,
  }), [copy, place, prepareDelete, pinRow, child, makeTask, Boolean(props.onMakeTask), Boolean(props.onMoveNote)]);
  const pageProps = { ...props, onSelect: select, onCreate: create };
  const searchResults = showingSearch
    ? props.renderSearch?.({ dark, query: searchQuery, onOpen: select, commands })
    : null;
  const noteContext = (noteId: string) =>
    ios || (noteId === selected?.id && !props.renderHistory)
      ? props.renderNoteContext?.({
          noteId,
          dark,
          onOpen: select,
          onDay: (date) => {
            props.onDay?.(date);
            changePage("daily");
          },
        })
      : null;
  const renderPage = (which: AppPage, active = true, bodyPosition?: Animated.Value, hideSelector = false) => {
    if (which === "files" || which === "notes") {
      if (desktop && which === "notes") return (
        props.renderSearch?.({
          dark,
          query: "",
          onOpen: select,
          browse: true,
          commands,
          onCreate: props.loading ? undefined : () => create(),
        })
      );
      const body = which === "files" ? props.renderFiles?.({ dark, active: active && !searchOpen }) : <Notes
          commands={commands}
          props={pageProps}
          colors={colors}
          closed={closedSections}
          setClosed={setClosedSections}
          expanded={expandedNotes}
          setExpanded={setExpandedNotes}
        />;
      if (desktop || !props.renderFiles) return body;
      return <>
        <View style={{ paddingLeft: 16, paddingRight: width < 400 * Math.max(viewport.fontScale, 1) ? 12 : 17,
          width: "100%", maxWidth: 800, alignSelf: "center", marginTop: 8, minHeight: 44,
          flexDirection: "row", alignItems: "center", gap: 6,
          opacity: hideSelector ? 0 : 1 }}>
          <View style={{ minWidth: 106, flexShrink: 1 }}>
            <Choice label="Заметки" icon="file-text" colors={colors} selected={which === "notes"}
              testID={active ? "library-notes" : undefined} onPress={() => changePage("notes")} />
          </View>
          <View style={{ minWidth: 96, flexShrink: 1 }}>
            <Choice label="Файлы" icon="folder" colors={colors} selected={which === "files"}
              testID={active ? "nav-files" : undefined} onPress={() => changePage("files")} />
          </View>
          {which === "notes" && <IconButton name="plus" label="Новая заметка" testID="create-note" colors={colors}
            disabled={props.loading} onPress={() => create()} iconColor={colors.onLime}
            style={{ marginLeft: "auto", backgroundColor: colors.lime }} />}
        </View>
        <Animated.View style={[{ flex: 1, minHeight: 0 }, bodyPosition && { transform: [{ translateX: bodyPosition }] }]}>
          {body}
        </Animated.View>
      </>;
    }
    if (which === "daily")
      return props.renderDaily?.({
        dark,
        underlayHeader: ios && immersive ? mobileHeader : undefined,
        onOpen: select,
        onOpenDraft: (id) => { select(id); setFresh(true); },
        onExpandedChange: setExpandedDraft,
        onTasks: () => changePage("tasks"),
        desktop,
        active: active && !searchOpen,
      });
    if (which === "tasks")
      return props.renderTasks?.({ dark, active: active && !searchOpen, onOpen: select });
    return (
      <SettingsPage app={props} colors={colors} dark={dark} active={active}
        automatic={props.dark == null && override == null} changeTheme={changeTheme}
        section={settingsSection} navigate={setSettingsSection} select={select} />
    );
  };
  const moving = props.notes.find(note => note.id === move);
  const noteActions = (selected: NoteSummary) => (
    <>
      <Status
        colors={colors}
        status={props.saveStatus}
        label={props.statusLabel}
        compact
        testID="save-status"
      />
      {selected.id === props.selectedNote?.id && props.publication && props.onPublish && (
        <Pressable testID="note-public-status" accessibilityRole="button"
          accessibilityLabel={props.publication.ahead ? newerVersions(props.publication.ahead) : "Версия опубликована"}
          onPress={props.onPublish} style={({ pressed }) => ({
            gap: 3, minHeight: desktop ? 32 : 44, minWidth: desktop ? 32 : 44, marginHorizontal: desktop ? 5 : 0,
            justifyContent: "center", flexDirection: "row", alignItems: "center", opacity: pressed ? 0.6 : 1,
          })}>
          <Icon name="globe2" color={colors.accent} size={19} />
          {props.publication.ahead > 0 && <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>
            +{props.publication.ahead}
          </Text>}
        </Pressable>
      )}
      {!desktop && agents && <AgentButton control={agents} colors={colors} compact />}
      {!selected.dailyDate && (
        <IconButton name="pin" label={selected.favorite ? "Открепить" : "Закрепить"} colors={colors}
          active={selected.favorite} iconColor={selected.favorite ? colors.accent : colors.muted}
          compact={desktop} testID="pin-document" onPress={() => pinRow(selected.id, !selected.favorite)} />
      )}
      {desktop && props.onAttach && !props.renderHistory && (
        <IconButton name="paperclip" label="Прикрепить файл или фото" colors={colors} compact testID="note-attach"
          onPress={() => { setMenu(false); props.onAttach?.(selected.id); }} />
      )}
      {!selected.dailyDate && props.onAddToNote && (
        <IconButton name="plus" label="Добавить в заметку" colors={colors} compact={desktop} testID="note-add"
          active={!!menu && !!menu.add} onPress={() => {
            Keyboard.dismiss();
            setMove(false);
            setMenu(menu && menu.add ? false : { add: true, requestDelete: prepareDelete(selected.id) });
          }} />
      )}
      <IconButton
        colors={colors}
        name="settings2"
        label="Действия с заметкой"
        compact={desktop} testID="note-more"
        active={!!menu && !menu.add}
        onPress={() => {
          Keyboard.dismiss();
          setMenu(menu && !menu.add ? false : { requestDelete: prepareDelete(selected.id) });
        }}
      />
    </>
  );
  // Keep file and photo insertion together in the Add menu on phones.
  // Daily documents do not have that menu, so retain their action entries.
  const mediaInAddMenu = !desktop && !selected?.dailyDate && !!props.onAddToNote;
  const addMedia = selected && (
    <>
      {!desktop && props.onAttach && (
        <MenuItem colors={colors} icon="paperclip" label="Прикрепить файл" testID="note-attach"
          onPress={() => { setMenu(false); props.onAttach?.(selected.id); }} />
      )}
      {props.onPhoto && (
        <MenuItem colors={colors} icon="image-plus" label="Добавить фото" testID="note-add-photo"
          onPress={() => { setMenu(false); props.onPhoto?.(selected.id); }} />
      )}
    </>
  );
  const noteMenu =
    selected && menu ? (
      <View
        style={[
          s.menu,
          desktop && { top: 43, right: 9, padding: 7, borderRadius: 13, width: 252 },
          // On iOS a percentage maxHeight can retain the keyboard-sized
          // viewport after WKWebView resigns. Use the actual backdrop bounds.
          menuViewport != null && { maxHeight: Math.max(0, menuViewport - s.menu.top - 12) },
          { backgroundColor: colors.surface, borderColor: colors.line },
        ]}
      >
        <ScrollView keyboardShouldPersistTaps="handled"
          style={[{ maxHeight: 540 }, Platform.OS === "ios" && { flexShrink: 1, flexGrow: 0 }]}>
          {menu.add ? (
            <>
              {mediaInAddMenu && addMedia}
              <MenuItem colors={colors} icon="tag" label="Свойство" testID="note-add-property"
                onPress={() => { setMenu(false); props.onAddToNote?.(selected.id, "property"); }} />
              <MenuItem colors={colors} icon="circle-check" label="Новая задача" testID="note-add-task"
                onPress={() => { setMenu(false); props.onAddToNote?.(selected.id, "task"); }} />
              <MenuItem colors={colors} icon="file-text" label="Дочерняя заметка" testID="note-add-child"
                onPress={() => follow()} />
            </>
          ) : (
            <>
              <View style={desktop && { paddingHorizontal: 10, paddingVertical: 6 }}>
              <Status
                colors={colors}
                status={props.saveStatus}
                label={props.statusLabel}
                testID="menu-save-status"
              />
              </View>
              <View style={desktop ? { height: StyleSheet.hairlineWidth, marginBottom: 4, backgroundColor: colors.line } : { height: 10 }} />
              {selected.dailyDate && props.onAddToNote && (
                <MenuItem colors={colors} icon="tag" label="Добавить свойство" testID="note-add-property"
                  onPress={() => { setMenu(false); props.onAddToNote?.(selected.id, "property"); }} />
              )}
              <MenuItem colors={colors} icon="link2" label={props.onPublish ? "Скопировать личную ссылку" : "Скопировать ссылку"} testID="copy-note-link"
                onPress={() => { setMenu(false); copy(selected.id); }} />
              {props.onPublish && (
                <MenuItem colors={colors} icon="globe2" label={props.publication ? "Публичная ссылка" : "Опубликовать"}
                  testID="note-publish" onPress={() => { setMenu(false); props.onPublish?.(); }} />
              )}
              {!selected.dailyDate && props.onPerson && (
                <MenuItem colors={colors} icon="user" label={selected.person ? "Карточка человека" : "Добавить в люди"}
                  testID="note-person" onPress={() => { setMenu(false); props.onPerson?.(selected.id); }} />
              )}
              {!mediaInAddMenu && addMedia}
              {!selected.dailyDate && (
                <>
                  {props.onMakeTask && !selected.task && (
                    <MenuItem colors={colors} icon="circle-check" label="Сделать задачей" testID="note-to-task"
                      onPress={() => { setMenu(false); props.onMakeTask?.(selected.id); }} />
                  )}
                  {props.onScheduleNote && (
                    <MenuItem
                      colors={colors}
                      icon="calendar"
                      label="Назначить встречу"
                      testID="schedule-note"
                      onPress={() => {
                        setMenu(false);
                        props.onScheduleNote?.();
                      }}
                    />
                  )}
                  <MenuItem
                    colors={colors}
                    icon={selected.favorite ? "pin-off" : "pin"}
                    label={selected.favorite ? "Открепить" : "Закрепить"}
                    testID="favorite-note"
                    onPress={() => {
                      props.onMetadata?.(selected.id, { favorite: !selected.favorite });
                      setMenu(false);
                    }}
                  />
                  <MenuItem
                    colors={colors}
                    icon="plus"
                    label="Дочерняя заметка"
                    testID="add-child"
                    onPress={() => create(selected.id)}
                  />
                  <MenuItem
                    colors={colors}
                    icon="folder"
                    label="Переместить"
                    testID="move-note"
                    onPress={() => { setMenu(false); setMove(selected.id); }}
                  />
                </>
              )}
              {props.onHistory && (
                <MenuItem
                  colors={colors}
                  icon="history"
                  label="История версий"
                  testID="note-history"
                  onPress={() => {
                    setMenu(false);
                    setFresh(false);
                    props.onHistory?.();
                  }}
                />
              )}
              <MenuItem
                colors={colors}
                icon="trash2"
                label={selected.sourceTask ? "Удалить страницу, оставить чекбокс" : selected.task ? "Удалить задачу" : "Удалить заметку"}
                testID="delete-note"
                danger
                onPress={menu.requestDelete}
              />
            </>
          )}
        </ScrollView>
      </View>
    ) : null;
  // Keep the 44 pt targets when both sharing and agents occupy the note bar.
  const tightBar = !!props.publication && !!agents && width < 380;
  const mobileBar = (selected: NoteSummary, activity: boolean) => !desktop && (ios || !props.renderHistory) && (
    <View style={[s.editorBar, { paddingHorizontal: width < 600 ? 14 : 28 },
      tightBar && { paddingHorizontal: 6, gap: 2 }]}>
      <IconButton
        colors={colors}
        name="arrow-left"
        label="Назад"
        testID="back-to-notes"
        onPress={goBack}
      />
      {(selected.dailyDate || activity) && (
        <Text testID={selected.dailyDate ? "document-day" : "activity-title"} accessibilityRole="header" numberOfLines={activity ? 2 : 1}
          style={{ color: colors.text, flexShrink: 1, fontWeight: "600", fontSize: 16, lineHeight: 22 }}>
          {title(selected)}
        </Text>
      )}
      <View style={[s.editorStatus, tightBar && { gap: width < 350 ? 0 : 4, marginRight: 0 }]}>{noteActions(selected)}</View>
    </View>
  );
  const immersive = !selected && page === "daily" && expandedDraft && !searchOpen;
  // Keep just the immediate predecessor live, even on a long chain of links.
  // Its editor still owns its document, but only the top route accepts input.
  const visibleNotes = desktop ? openNotes : !selected ? [] : ios && previous ? [previous, selected] : [selected];
  const documents = visibleNotes.map((note) => {
    const active = selected?.id === note.id;
    const history = active && props.renderHistory;
    const interactive = active && !searchOpen && !history;
    const pane = (
      <View
        key={note.id}
        testID={desktop ? `document-pane-${note.id}` : undefined}
        style={[s.documentPane, !ios && !active && s.hiddenPane]}
        pointerEvents={active && !searchOpen ? "auto" : "none"}
        accessibilityElementsHidden={!active || searchOpen}
        importantForAccessibility={active && !searchOpen ? "auto" : "no-hide-descendants"}
        {...webA11y({ hidden: !active || searchOpen })}
        {...(Platform.OS === "web" && { inert: !active || searchOpen })}
      >
        {(ios || desktop || !history) && (
          <View
            style={[s.document, !ios && history && s.hiddenPane]}
            pointerEvents={history ? "none" : "auto"}
            accessibilityElementsHidden={Boolean(history)}
            importantForAccessibility={history ? "no-hide-descendants" : "auto"}
            {...webA11y({ hidden: Boolean(history) })}
          >
            {mobileBar(note, active && !!props.activityOpen)}
            {noteContext(note.id)}
            <View style={s.document}>
              {props.renderEditor({
                noteId: note.id,
                onRelated: follow,
                onChild: () => follow(),
                dark,
                autoFocus: fresh && active,
                // Keyboard.dismiss() cannot resign the editor inside WKWebView.
                // Pause it behind a menu without reloading or losing selection.
                active: interactive && (desktop || !menu),
                desktop,
              })}
            </View>
          </View>
        )}
        {!ios && history ? props.renderHistory!({ dark }) : null}
      </View>
    );
    if (!ios) return pane;
    return (
      <BackLayer key={note.id} background={colors.background} onBack={goBack} covered={!interactive}
        disabled={!!menu || !!moving || !!deletion}>
        {pane}
      </BackLayer>
    );
  });
  // Keep the text controls, iframe and scroll view in the same React tree as a
  // browser window crosses 900 px. Only the surrounding navigation changes.
  const covered = ios && !!selected;
  // An external search command can arrive while a note is open. Put the
  // search above it, so cancelling always reveals the current document.
  const searchAboveNote = covered && searchOpen;
  const mobileHeader = !desktop && (ios || !selected || searchOpen) && (
    <View style={s.headerWidth}>
      <MobileNavigation
        agents={agents}
        page={page === "files" ? "notes" : page}
        onChange={changePage}
        colors={colors}
        searchOpen={showingSearch}
        searchQuery={searchQuery}
        onSearchOpen={openSearch}
        onSearchClose={closeSearch}
        onSearchChange={setSearchQuery}
      />
    </View>
  );
  const results = !desktop && showingSearch && (
    <View testID="search-page" style={[s.searchOverlay, { backgroundColor: colors.background }]}>
      {searchResults}
    </View>
  );
  const section = (
    <View style={s.page} collapsable={!ios} pointerEvents={covered ? "none" : "auto"} accessibilityElementsHidden={covered}>
      {!searchAboveNote && !immersive && mobileHeader}
      <View style={s.document}>
        {!ios && documents}
        {starting && (
          <NewTabPage notes={props.notes} colors={colors} create={() => create()} select={select} search={openSearch} />
        )}
        {(ios || !selected) && !starting && (
          <MobilePageTransition page={page} desktop={desktop} interactive={!showingSearch && !covered} renderPage={renderPage} />
        )}
        {results && !searchAboveNote && (
          <BackLayer background={colors.background} onBack={closeSearch} covered={covered}>
            {results}
          </BackLayer>
        )}
      </View>
    </View>
  );
  const workspace = ios ? (
    <View style={s.page}>
      {section}
      {documents}
      {selected && props.renderHistory?.({ dark })}
      {searchAboveNote && (
        <BackLayer background={colors.background} onBack={closeSearch}>
          {mobileHeader}
          <View style={s.document}>{results}</View>
        </BackLayer>
      )}
    </View>
  ) : section;
  const feedback = !!props.error && (
    <View style={[s.banners, desktop && s.desktopBanners]} pointerEvents="box-none">
        <View
          testID="save-error"
          accessibilityRole="alert"
          style={[s.banner, { backgroundColor: colors.urgent, borderColor: colors.danger }]}
        >
          <Text style={{ color: colors.text, flex: 1, fontSize: 13, paddingVertical: 6 }}>{props.error}</Text>
          <Pressable accessibilityRole="button" onPress={props.onRetry} style={s.bannerAction}>
            <Text style={{ color: colors.danger }}>Повторить</Text>
          </Pressable>
        </View>
    </View>
  );
  return (
    <View testID="doompile-app" style={[s.root, { backgroundColor: colors.background }]}>
      <WorkspaceScreen.Provider value={agents?.workspace}>
      <RemovedRows.Provider value={props.removedRows}>
      <DesktopMode.Provider value={desktop}>
      <SwipeGroup route={searchOpen ? "search" : starting ? "start" : selected?.id ?? page}>
      <PrepareTaskDeletion.Provider value={prepareTaskDelete}>
      <WorkspaceShortcut.Provider value={desktop && props.shortcutsReady ? deviceAction : null}>
      <DismissPopover.Provider value={dismissPopover}>
      <SheetHost dismiss={dismissSheet}>
        <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}
          onLayout={Platform.OS === "macos" ? e => setMeasured(e.nativeEvent.layout.width) : undefined}>
        <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}
          pointerEvents={agents?.panel && !pinned ? "none" : "auto"}
          accessibilityElementsHidden={!!agents?.panel && !pinned}
          importantForAccessibility={agents?.panel && !pinned ? "no-hide-descendants" : "auto"}
          {...(Platform.OS === "web" && { inert: !!agents?.panel && !pinned })}>
        {Platform.OS === "ios" ? workspace : (
          <DesktopShell
            agents={agents}
            width={width - (agents?.panel ? panelWidth : 0)}
            enabled={desktop && !immersive}
            commands={commands}
            colors={colors}
            notes={props.notes}
            activePage={page}
            sidebarCommand={toggleSidebar}
            selectedNoteId={starting ? newTab.noteId : selected?.id ?? null}
            documents={openNotes.map((note) => ({ noteId: note.id, title: title(note), daily: !!note.dailyDate }))
              .concat(starting ? [newTab] : [])}
            onNewTab={startTab}
            onSelectPage={changePage}
            onSelectNote={select}
            onCloseNote={closeDocument}
            onCreateNote={create}
            searchOpen={desktop && searchOpen}
            searchQuery={searchQuery}
            onSearchOpen={openSearch}
            onSearchClose={closeSearch}
            onSearchChange={setSearchQuery}
            headerActions={selected && noteActions(selected)}
            recording={desktop && props.renderRecording?.({ dark })}
            footerStatus={!selected && <Status compact colors={colors} status={props.saveStatus} label={props.statusLabel} />}
            searchOverlay={searchResults}
            loading={props.loading}
          >
            {workspace}
          </DesktopShell>
        )}
        </View>
        {agents?.panel && (
          <View style={pinned ? { width: panelWidth } : [StyleSheet.absoluteFill, { zIndex: 5 }]}>
            <AgentPanel key={agents.panel.key} agents={agents} notes={props.notes} colors={colors} currentNote={searchOpen ? undefined : selected ?? undefined}
              openNote={id => { select(id); if (!pinned) agents.close(); }} />
          </View>
        )}
        </View>
        {!desktop && !agents?.panel && props.renderRecording?.({ dark })}
        {feedback}
        {noteMenu && (
          <Pressable
            accessibilityRole="button"
            {...dismissArea} accessibilityLabel="Закрыть меню"
            onLayout={Platform.OS === "ios" ? event => setMenuViewport(event.nativeEvent.layout.height) : undefined}
            onPress={() => {
              setMove(false);
              setMenu(false);
            }}
            style={StyleSheet.absoluteFill}
          />
        )}
        {noteMenu}
        {receipt}
        {moving && <MoveNoteSheet note={moving} notes={props.notes} colors={colors}
          close={() => setMove(false)} move={place} />}
        {deletion && (
          <ConfirmNoteDeletion note={deletion.note} recording={recordingTarget} checklist={!!deletion.sourceId}
            colors={colors} close={() => setDeletion(undefined)} confirm={confirmDelete} />
        )}
        {props.renderOverlay?.({ dark })}
        {capturePrompt(colors)}
      </SheetHost>
      </DismissPopover.Provider>
      </WorkspaceShortcut.Provider>
      </PrepareTaskDeletion.Provider>
      </SwipeGroup>
      </DesktopMode.Provider>
      </RemovedRows.Provider>
      </WorkspaceScreen.Provider>
    </View>
  );
}
function MenuItem({
  colors,
  icon,
  label,
  testID,
  onPress,
  danger,
}: {
  colors: AppColors;
  icon: Parameters<typeof Icon>[0]["name"];
  label: string;
  testID?: string;
  onPress: () => void;
  danger?: boolean;
}) {
  const desktop = useDesktop();
  const { hovered, ...hover } = useHover();
  return (
    <Pressable
      {...(desktop && hover)}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [s.menuItem, desktop && { paddingHorizontal: 9, minHeight: 34, gap: 9, borderRadius: 7 },
        { backgroundColor: hovered || pressed ? colors.tool : "transparent", opacity: pressed ? .6 : 1 }]}
    >
      <Icon name={icon} color={danger ? colors.danger : colors.text} size={desktop ? 17 : 20} />
      <Text
        style={{
          color: danger ? colors.danger : colors.text,
          fontSize: desktop ? 14 : 15,
          flex: 1,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
const s = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  page: { flex: 1, minHeight: 0 },
  headerWidth: { width: "100%", alignSelf: "center" },
  notesPage: {
    flex: 1,
    minHeight: 0,
    width: "100%",
    maxWidth: 800,
    alignSelf: "center",
  },
  noteContent: { paddingHorizontal: 18, paddingBottom: 36 },
  noteSection: { marginBottom: 12 },
  sectionLabel: {
    flexDirection: "row",
    gap: 9,
    alignItems: "center",
    minHeight: 44,
    marginBottom: 4,
  },
  favoritesEmpty: { fontSize: 13, lineHeight: 20, paddingTop: 5 },
  empty: { paddingTop: 72, alignItems: "center", gap: 15 },
  emptyTitle: {
    fontSize: 23,
    fontWeight: "700",
    letterSpacing: -0.4,
    textAlign: "center",
  },
  emptyBody: {
    fontSize: 15,
    lineHeight: 23,
    textAlign: "center",
    maxWidth: 320,
  },
  offline: { fontSize: 13, paddingVertical: 14 },
  editorBar: { height: 64, flexDirection: "row", alignItems: "center", gap: 8 },
  editorStatus: { marginLeft: "auto", marginRight: 6, flexDirection: "row", alignItems: "center", gap: 8 },
  status: { flexDirection: "row", alignItems: "center", gap: 7, flexShrink: 1 },
  document: { flex: 1, minHeight: 0 },
  // Keep retained WKWebView hosts mounted with the full workspace frame.
  // Inactive native layers yield pointer and accessibility focus above.
  documentPane:
    Platform.OS === "macos" ? { ...StyleSheet.absoluteFillObject, minHeight: 0 } : { flex: 1, minHeight: 0 },
  hiddenPane:
    Platform.OS === "macos" ? { ...StyleSheet.absoluteFillObject, opacity: 0 } : { display: "none" },
  searchOverlay: { ...StyleSheet.absoluteFillObject, zIndex: 2 },
  menu: {
    position: "absolute",
    top: 62,
    right: 18,
    left: undefined,
    width: 286,
    maxWidth: "90%",
    maxHeight: "80%",
    borderWidth: 1,
    borderRadius: 18,
    padding: 17,
    shadowColor: "#000",
    shadowOpacity: 0.15,
    shadowRadius: 22,
    elevation: 8,
  },
  menuItem: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 46,
    gap: 12,
  },
  banners: {
    // Reserve room for actions even with the keyboard or recorder open.
    paddingHorizontal: 12,
    paddingBottom: 10,
    gap: 4,
    alignItems: "center",
  },
  desktopBanners: { paddingHorizontal: 28, paddingBottom: 16 },
  banner: {
    maxWidth: 780,
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 15,
    paddingLeft: 14,
    paddingRight: 6,
    minHeight: 46,
    gap: 8,
  },
  bannerAction: {
    minHeight: 44,
    paddingHorizontal: 10,
    justifyContent: "center",
  },
});
export type { DoompileAppProps, EditorRenderProps, NoteSummary, SaveStatus } from "./types";
