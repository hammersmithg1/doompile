import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import {
  Keyboard,
  PanResponder,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type ViewProps,
  type ViewStyle,
} from "react-native";
import { AgentButton } from "./AgentPanel";
import { desktopCanvas, type AppColors } from "./theme";
import type { NoteSummary } from "./types";
import { tabLayout, type AppPage, type OpenDocumentTab } from "./navigation";
import { useNoteRows } from "./NoteRows";
import { SwipeScrollView } from "./SwipeActions";
import { SearchCommands, type SearchCommand } from "./SearchCursor";
import { type NoteCommands } from "./NoteActions";
import { Action, Choice, Sheet } from "./Controls";
import { DocumentPaneSize } from "./OpeningText";
import { Pressable, pointerStyle, commandKey, hint, Icon, IconButton, useHover, useListAction, webA11y } from "./Ui";

export interface DesktopShellProps {
  enabled: boolean;
  agents?: import("./agent-client").AgentControls;
  inset?: number;
  sidebarCommand: { current: (() => void) | undefined };
  commands: NoteCommands;
  colors: AppColors;
  notes: NoteSummary[];
  activePage: AppPage;
  selectedNoteId: string | null;
  documents: OpenDocumentTab[];
  onSelectPage: (page: AppPage) => void;
  onSelectNote: (noteId: string) => void;
  onCloseNote: (noteId: string) => void;
  onCreateNote: (parentId?: string) => void;
  onNewTab: () => void;
  onSearchOpen: () => void;
  onSearchClose: () => void;
  onSearchChange: (query: string) => void;
  searchOpen: boolean;
  searchQuery: string;
  loading?: boolean;
  children: ReactNode;
  headerActions?: ReactNode;
  recording?: ReactNode;
  footerStatus?: ReactNode;
  searchOverlay?: ReactNode;
}

const sectionTabs = {
  daily: ["inbox", "Daily Inbox"],
  profile: ["settings", "Настройки"],
  notes: ["file", "Библиотека"],
  tasks: ["circle-check", "Задачи"],
  search: ["search", "Поиск"],
} as const;

const sections = [
  ["daily", "Daily Inbox", "inbox"],
  ["tasks", "Задачи", "circle-check"],
  ["notes", "Библиотека", "layers"],
] as const;

function Destination({ page, label, icon, colors, select, current, rail }: {
  page: AppPage; label: string; icon: Parameters<typeof Icon>[0]["name"];
  colors: AppColors; select: (page: AppPage) => void; current: boolean; rail: boolean;
}) {
  const { hovered, ...hover } = useHover();
  return (
    <Pressable {...hover} {...hint(label)}
      accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ selected: current }} {...webA11y({ selected: current })}
      testID={`nav-${page}`} onPress={() => select(page)}
      style={({ pressed }) => [styles.sectionButton, rail && { justifyContent: "center", paddingHorizontal: 0 },
        { backgroundColor: pressed || hovered && !current ? colors.tool : current ? colors.surface : "transparent",
          borderColor: current ? colors.line : "transparent" }]}>
      <Icon name={icon} size={18} color={current ? colors.text : colors.muted} />
      {!rail && <Text style={{ color: colors.text, fontSize: 14, fontWeight: current ? "600" : "500" }}>{label}</Text>}
    </Pressable>
  );
}


const clampWidth = (width: number) => Math.min(360, Math.max(224, width));

const NoteTree = memo(
  function NoteTree({
    commands,
    notes,
    colors,
    selectedId,
    onSelect,
    loading,
    onCreate,
    expansion,
    onToggle,
  }: {
    notes: NoteSummary[];
    commands: NoteCommands;
    colors: AppColors;
    selectedId: string | null;
    onSelect: (id: string) => void;
    loading: boolean;
    onCreate: () => void;
    expansion: Map<string, boolean>;
    onToggle: (id: string, open: boolean) => void;
  }) {
    const { entries, favorites, surface, root, row, error } = useNoteRows({
      notes, colors, commands, select: onSelect, expansion, toggle: onToggle, desktop: true, selected: selectedId,
    });
    const [limit, setLimit] = useState(60);
    return (
      <View style={{ flex: 1, minHeight: 0 }} ref={surface.view} collapsable={false}>
      {error}
      <SwipeScrollView ref={surface.scroll} {...surface.scrollProps}
        testID="desktop-note-tree"
        style={{ flex: 1 }}
        contentContainerStyle={styles.treeContent}
        keyboardShouldPersistTaps="handled"
      >
        {favorites.length > 0 && (
          <View style={styles.treeSection}>
            <Text style={[styles.sectionLabel, { color: colors.muted }]}>Избранное</Text>
            {favorites.slice(0, limit).map((note) => row(note, 0, "favorites"))}
            {favorites.length > limit && (
              <Choice colors={colors} label="Показать ещё" onPress={() => setLimit((n) => n + 60)} />
            )}
          </View>
        )}
        <View style={styles.treeSection}>
          <View {...root} style={[styles.sectionHeading, root.style]}>
            <Text style={[styles.sectionLabel, { flex: 1, paddingHorizontal: 0, color: colors.muted, marginBottom: 0 }]}>Мои заметки</Text>
            <IconButton
              colors={colors}
              compact name="square-pen"
              label="Новая заметка"
              testID="create-note"
              disabled={loading}
              onPress={onCreate}
              style={styles.smallButton}
            />
          </View>
          {loading ? (
            <Text style={[styles.emptyTree, { color: colors.muted }]}>Загружаем заметки…</Text>
          ) : entries.length ? (
            <>
              {entries.slice(0, limit).map((entry) => row(entry.note, entry.depth))}
              {entries.length > limit && (
                <Choice colors={colors} label="Показать ещё" onPress={() => setLimit((n) => n + 60)} />
              )}
            </>
          ) : (
            <Text style={[styles.emptyTree, { color: colors.muted }]}>
              Создай заметку кнопкой с карандашом.
            </Text>
          )}
        </View>
      </SwipeScrollView>
      {surface.overlay}
      </View>
    );
  },
  (a, b) =>
    a.colors === b.colors &&
    a.commands === b.commands &&
    a.selectedId === b.selectedId &&
    a.loading === b.loading &&
    a.expansion === b.expansion &&
    a.onSelect === b.onSelect &&
    a.onCreate === b.onCreate &&
    a.onToggle === b.onToggle &&
    (a.notes === b.notes ||
      (a.notes.length === b.notes.length &&
        a.notes.every((entry, i) => {
          const next = b.notes[i];
          return (
            entry.id === next.id &&
            entry.title === next.title &&
            entry.parentId === next.parentId &&
            entry.createdAt === next.createdAt && entry.treeOrder === next.treeOrder &&
            entry.person === next.person && entry.meeting === next.meeting &&
            entry.taskOnly === next.taskOnly &&
            entry.task === next.task && entry.favorite === next.favorite
          );
        }))),
);

function DocumentTabs({
  documents, activePage, selectedNoteId, searchOpen, colors, loading, onSelectNote, onCloseNote, onSection, onNewTab,
}: Pick<DesktopShellProps, "documents" | "activePage" | "selectedNoteId" | "searchOpen" | "colors" |
  "loading" | "onSelectNote" | "onCloseNote" | "onNewTab"> & { onSection: () => void }) {
  const [width, setWidth] = useState(0);
  const [start, setStart] = useState(0);
  const [menu, setMenu] = useState(false);
  const menuButton = useRef<View>(null);
  const [sectionIcon, sectionTitle] = sectionTabs[searchOpen ? "search" : activePage];
  const selected = documents.findIndex(doc => doc.noteId === selectedNoteId);
  const { compact, first, capacity, tabWidth, overflow } =
    tabLayout(width, documents.length, selected, start);
  // Keep the visible range stable when activating a neighbour. All documents
  // stay mounted in their own panes, including the ones in the overflow menu.
  useLayoutEffect(() => { setStart(first); }, [first]);
  useEffect(() => { if (!overflow) setMenu(false); }, [overflow]);
  return (
    <View
      onLayout={e => setWidth(e.nativeEvent.layout.width)}
      accessibilityRole={Platform.OS === "web" ? "tablist" : undefined}
      accessibilityLabel="Открытые страницы"
      style={styles.tabs}
    >
      <Pressable
        {...hint(sectionTitle)}
        accessibilityRole={Platform.OS === "web" ? "tab" : "button"}
        accessibilityLabel={sectionTitle}
        accessibilityState={{ selected: searchOpen || !selectedNoteId }}
        {...webA11y({ selected: searchOpen || !selectedNoteId })}
        testID="desktop-section-tab"
        onPress={onSection}
        style={({ pressed }) => [styles.documentTab, { maxWidth: compact ? 38 : 130,
          backgroundColor: searchOpen || !selectedNoteId || pressed ? desktopCanvas(colors) : "transparent",
        }]}>
        <Icon name={sectionIcon} color={colors.muted} size={16} />
        {!compact && <Text testID="desktop-section-title" numberOfLines={1}
          style={[styles.tabTitle, { color: colors.text, fontWeight: !selectedNoteId ? "600" : "400" }]}>
          {sectionTitle}
        </Text>}
      </Pressable>
      {documents.slice(first, first + capacity).map(document => {
        const active = !searchOpen && selectedNoteId === document.noteId;
        const title = document.title.trim() || "Без названия";
        return (
          <View key={document.noteId}
            style={[styles.documentTab, styles.openTab, {
              maxWidth: tabWidth, backgroundColor: active ? desktopCanvas(colors) : "transparent",
            }]}>
            <Pressable
              accessibilityRole={Platform.OS === "web" ? "tab" : "button"}
              {...hint(title)}
              accessibilityLabel={title}
              accessibilityState={{ selected: active }}
              {...webA11y({ selected: active })}
              testID={`desktop-tab-${document.noteId}`}
              onPress={() => onSelectNote(document.noteId)}
              style={styles.tabSelect}
            >
              {tabWidth >= 148 && <Icon name={document.daily ? "calendar" : "file"}
                size={16} color={active ? colors.text : colors.muted} />}
              <Text numberOfLines={1} style={[styles.tabTitle, { color: colors.text, fontWeight: active ? "600" : "400" }]}>
                {title}
              </Text>
            </Pressable>
            <IconButton
              colors={colors} name="x" size={14} label={`Закрыть вкладку ${title}`}
              testID={`desktop-close-tab-${document.noteId}`}
              onPress={() => onCloseNote(document.noteId)}
              style={styles.tabClose}
            />
          </View>
        );
      })}
      <IconButton
        colors={colors} name="plus" label="Новая вкладка"
        size={17} testID="desktop-new-tab" disabled={loading}
        onPress={onNewTab} style={styles.chromeButton}
      />
      {overflow && <View ref={menuButton} collapsable={false}>
        <IconButton colors={colors} compact name="list" label="Все вкладки" testID="desktop-all-tabs"
          active={menu} onPress={() => setMenu(true)} />
      </View>}
      {overflow && menu && <Sheet colors={colors} title={`Все вкладки · ${documents.length}`}
        anchor={menuButton} close={() => setMenu(false)}>
        {documents.map(doc =>
          <Action key={doc.noteId} colors={colors}
            testID={`desktop-switch-${doc.noteId}`}
            icon={!searchOpen && doc.noteId === selectedNoteId ? "check" : doc.daily ? "calendar" : "file"}
            label={doc.title.trim() || "Без названия"}
            onPress={() => { setMenu(false); onSelectNote(doc.noteId); }} />
        )}
      </Sheet>}
    </View>
  );
}

export function DesktopShell({
  agents, inset = 0,
  commands,
  colors,
  sidebarCommand,
  notes,
  activePage,
  selectedNoteId,
  documents,
  onSelectPage,
  onSelectNote,
  onCloseNote,
  onCreateNote,
  onNewTab,
  onSearchOpen,
  onSearchClose,
  onSearchChange,
  searchOpen,
  searchQuery,
  enabled,
  loading = false,
  children,
  headerActions,
  recording,
  footerStatus,
  searchOverlay,
}: DesktopShellProps) {
  const viewport = useWindowDimensions();
  // Dimensions can be the monitor size during macOS launch. Use the actual
  // Fabric root for all subsequent sidebar and tab layout decisions.
  const [measured, setMeasured] = useState(0);
  const mac = Platform.OS === "macos";
  const width = mac && measured ? measured : viewport.width - inset;
  const compact = width < 710;
  const [collapsed, setCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(246);
  const visibleWidth = Math.min(width - 480, sidebarWidth);
  const [pane, setPane] = useState<{ width: number; height: number }>();
  const [expansion, setExpansion] = useState<Map<string, boolean>>(new Map());
  const widthRef = useRef(sidebarWidth);
  widthRef.current = visibleWidth;
  const dragStart = useRef(246);
  const pointerResize = useRef<{ id: number; x: number; width: number } | null>(null);
  const search = useRef<TextInput>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const searchCommand = useRef<SearchCommand | null>(null);
  // A small Mac window keeps persistent navigation. Search moves into the
  // content pane instead of covering the active page with a navigation drawer.
  const shown = enabled && !compact && !collapsed;
  useEffect(() => {
    if (!shown || compact) pointerResize.current = null;
  }, [shown, compact]);
  useEffect(() => {
    if (!searchOpen) return;
    search.current?.focus();
  }, [searchOpen, shown, compact]);
  const resizing = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dx) > Math.abs(gesture.dy),
        onPanResponderGrant: () => {
          dragStart.current = widthRef.current;
        },
        onPanResponderMove: (_, gesture) => setSidebarWidth(clampWidth(dragStart.current + gesture.dx)),
      }),
    [],
  );
  // React Native Web forwards DOM pointer events here; the shared ViewProps
  // describe native pointer events, which do not expose DOM pointer capture.
  const webResizing: ViewProps =
    Platform.OS === "web"
      ? ({
          onPointerDown: (event: PointerEvent<HTMLElement>) => {
            if (event.button !== 0 || !event.isPrimary) return;
            event.preventDefault();
            pointerResize.current = { id: event.pointerId, x: event.clientX, width: widthRef.current };
            event.currentTarget.setPointerCapture(event.pointerId);
          },
          onPointerMove: (event: PointerEvent<HTMLElement>) => {
            const start = pointerResize.current;
            if (!start || start.id !== event.pointerId || !(event.buttons & 1)) return;
            setSidebarWidth(clampWidth(start.width + event.clientX - start.x));
          },
          onPointerUp: (event: PointerEvent<HTMLElement>) => {
            if (pointerResize.current?.id !== event.pointerId) return;
            pointerResize.current = null;
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
          },
          onPointerCancel: (event: PointerEvent<HTMLElement>) => {
            if (pointerResize.current?.id === event.pointerId) pointerResize.current = null;
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
          },
        } as unknown as ViewProps)
      : resizing.panHandlers;
  const selectPage = (page: AppPage) => {
    search.current?.blur();
    Keyboard.dismiss();
    onSearchClose();
    onSelectPage(page);
  };
  const selectNote = (id: string) => {
    search.current?.blur();
    onSearchClose();
    onSelectNote(id);
  };
  const createNote = () => {
    search.current?.blur();
    onSearchClose();
    onCreateNote();
  };
  const treeSelect = useListAction(selectNote);
  const treeCreate = useListAction(createNote);
  const treeToggle = useListAction((id: string, open: boolean) =>
    setExpansion((old) => new Map(old).set(id, open)),
  );
  const ordinaryNotes = useMemo(() => notes.filter((note) => !note.dailyDate), [notes]);
  const closeSearch = () => {
    search.current?.blur();
    Keyboard.dismiss();
    onSearchClose();
  };
  const toggleSidebar = useListAction(() => {
    if (searchOpen) closeSearch();
    if (!compact) setCollapsed(!collapsed);
  });
  useLayoutEffect(() => {
    sidebarCommand.current = enabled ? toggleSidebar : undefined;
    return () => { sidebarCommand.current = undefined; };
  }, [enabled, sidebarCommand, toggleSidebar]);
  const searchField = (
    <View style={[styles.searchBox, {
      backgroundColor: searchOpen ? colors.surface : colors.background,
      borderColor: searchFocused ? colors.link : searchOpen ? colors.muted : colors.line,
    }]}>
      {!searchOpen && <Icon name="search" size={16} color={colors.muted} />}
      <TextInput
        ref={search}
        testID="desktop-search-input"
        accessibilityLabel="Поиск заметок"
        placeholder="Поиск"
        placeholderTextColor={colors.muted}
        value={searchOpen ? searchQuery : ""}
        onFocus={() => { setSearchFocused(true); onSearchOpen(); }}
        onBlur={() => setSearchFocused(false)}
        onChangeText={onSearchChange}
        blurOnSubmit={false}
        onSubmitEditing={() => searchCommand.current?.("Enter")}
        {...(Platform.OS === "macos" ? {
          // Draw focus around the entire search field, including the clear button.
          enableFocusRing: false,
          keyDownEvents: [{ key: "ArrowUp" }, { key: "ArrowDown" }],
          onKeyDown: ({ nativeEvent: { key } }: { nativeEvent: { key: string } }) => {
            if (key === "ArrowUp" || key === "ArrowDown") searchCommand.current?.(key);
          },
        } : {
          onKeyPress: event => {
            const { key, isComposing } = event.nativeEvent as unknown as KeyboardEvent;
            if (isComposing) return;
            if (key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              closeSearch();
            }
            if (key === "ArrowUp" || key === "ArrowDown") {
              event.preventDefault();
              searchCommand.current?.(key);
            }
          },
        })}
        style={[
          styles.searchInput,
          { color: colors.text },
          Platform.OS === "web" ? ({ outlineStyle: "none" } as unknown as ViewStyle) : {},
        ]}
      />
      {searchOpen ? (
        <IconButton colors={colors} name="x" label="Закрыть поиск" compact testID="desktop-close-search"
          onPress={closeSearch} />
      ) : (
        <Text pointerEvents="none" style={{ fontSize: 11, paddingRight: 4, color: colors.muted }}>
          {commandKey} {agents?.shortcuts.search ? "⇧ " + agents.shortcuts.search : "K"}
        </Text>
      )}
    </View>
  );
  const railToggle = !compact && (
    <IconButton name="panel-left" label={shown ? "Скрыть боковую панель" : "Показать боковую панель"}
      colors={colors} testID="desktop-toggle-sidebar" onPress={toggleSidebar} size={18} style={styles.chromeButton} />
  );
  const sidebar = enabled && (
    <View style={[styles.sidebar, { width: shown ? visibleWidth : 48,
      backgroundColor: colors.sidebar, borderRightColor: colors.line }]}>
      {mac && <View style={styles.titleSpace} pointerEvents="box-none">{shown && railToggle}</View>}
      {shown ? (
        <View style={[styles.searchRow, mac && { minHeight: 44, paddingTop: 1 }]}>
          {searchField}
          {!mac && railToggle}
        </View>
      ) : (
        <View style={{ alignItems: "center", paddingVertical: 6, gap: 4 }}>
          {railToggle}
          <IconButton colors={colors} name="search" label="Поиск" testID="desktop-open-search"
            onPress={onSearchOpen} style={styles.chromeButton} size={18} active={searchOpen} />
        </View>
      )}
      <View style={[styles.sections, !shown && { paddingHorizontal: 5 }]}>
        {sections.map(([key, text, icon]) => (
          <Destination key={key} page={key} label={text} icon={icon} colors={colors} select={selectPage}
            current={!searchOpen && !selectedNoteId && activePage === key} rail={!shown} />
        ))}
      </View>
      {shown ? (
        <NoteTree
          commands={commands}
          notes={ordinaryNotes}
          colors={colors}
          selectedId={searchOpen ? null : selectedNoteId}
          onSelect={treeSelect}
          loading={loading}
          onCreate={treeCreate}
          expansion={expansion}
          onToggle={treeToggle}
        />
      ) : <View style={{ flex: 1 }} />}
      <View style={[styles.sidebarFooter, { borderTopColor: colors.line }, !shown && { paddingHorizontal: 5 }]}>
        {agents && <AgentButton compact={!shown} control={agents} colors={colors} />}
        <Destination page="profile" label="Настройки" icon="settings" colors={colors} select={selectPage}
          current={!searchOpen && !selectedNoteId && activePage === "profile"} rail={!shown} />
        {shown && footerStatus && <View pointerEvents="none" style={styles.footerStatus}>{footerStatus}</View>}
      </View>
    </View>
  );
  const resizeKeyboard =
    Platform.OS === "web"
      ? {
          tabIndex: 0 as const,
          role: "separator" as const,
          "aria-orientation": "vertical",
          "aria-valuemin": 224,
          "aria-valuemax": 360,
          "aria-valuenow": sidebarWidth,
          onKeyDown: (event: { key: string; preventDefault: () => void }) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            setSidebarWidth((value) =>
              event.key === "Home"
                ? 224
                : event.key === "End"
                  ? 360
                  : clampWidth(value + (event.key === "ArrowRight" ? 16 : -16)),
            );
          },
        }
      : {};
  return (
    <View testID={enabled ? "desktop-shell" : undefined}
      onLayout={mac ? e => setMeasured(e.nativeEvent.layout.width) : undefined}
      style={[styles.root, enabled && { backgroundColor: desktopCanvas(colors) }]}>
      {sidebar}
      {shown && (
        <View
          testID="desktop-sidebar-resizer"
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Ширина боковой панели"
          accessibilityValue={{
            min: 224,
            max: 360,
            now: visibleWidth,
            ...(Platform.OS === "macos" ? { text: String(Math.round(visibleWidth)) } : {}),
          }}
          accessibilityActions={[
            { name: "increment", label: "Шире" },
            { name: "decrement", label: "Уже" },
          ]}
          onAccessibilityAction={(event) =>
            setSidebarWidth((value) =>
              clampWidth(value + (event.nativeEvent.actionName === "increment" ? 16 : -16)),
            )
          }
          {...resizeKeyboard}
          {...webResizing}
          style={[
            styles.resizer,
            Platform.OS === "web"
              ? ({
                  cursor: "col-resize",
                  touchAction: "none",
                } as unknown as ViewStyle)
              : pointerStyle("col-resize"),
          ]}
        >
          <View style={[styles.resizeLine, { backgroundColor: colors.line }]} />
        </View>
      )}
      <View style={styles.workspace}>
        {enabled && <View
          style={[
            styles.tabBar,
            {
              backgroundColor: colors.sidebar,
              paddingLeft: mac && !shown ? 42 : 6,
            },
          ]}
        >
          <DocumentTabs
            documents={documents} activePage={activePage} selectedNoteId={selectedNoteId}
            searchOpen={searchOpen} colors={colors} loading={loading}
            onSelectNote={selectNote} onCloseNote={onCloseNote}
            onSection={() => searchOpen ? search.current?.focus() : selectPage(activePage)}
            onNewTab={onNewTab}
          />
          {!searchOpen && headerActions &&
            <View style={[styles.headerActions, { borderLeftColor: colors.line }]}>{headerActions}</View>}
        </View>}
        {recording}
        <View style={styles.workspace}>
          <View
            style={styles.content}
            onLayout={Platform.OS !== "macos" ? undefined : ({ nativeEvent }) => {
              const { width, height } = nativeEvent.layout;
              if (width && height) setPane((prev) => prev?.width === width && prev.height === height ? prev : { width, height });
            }}
            pointerEvents={searchOpen ? "none" : "auto"}
            accessibilityElementsHidden={searchOpen}
            importantForAccessibility={searchOpen ? "no-hide-descendants" : "auto"}
            {...webA11y({ hidden: searchOpen })}
            {...(Platform.OS === "web" && { inert: searchOpen })}
          >
            <DocumentPaneSize.Provider value={pane}>{children}</DocumentPaneSize.Provider>
          </View>
          {searchOpen && (
            <View
              testID="desktop-search-panel"
              style={[styles.searchPanel, { backgroundColor: desktopCanvas(colors) }]}
            >
              {!shown && <View style={styles.searchRow}>{searchField}</View>}
              <SearchCommands.Provider value={searchCommand}>{searchOverlay}</SearchCommands.Provider>
            </View>
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, flexDirection: "row" },
  sidebar: {
    flexShrink: 0,
    minHeight: 0,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  searchRow: {
    minHeight: 54,
    paddingHorizontal: 10,
    paddingVertical: 9,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  searchBox: {
    flex: 1,
    minWidth: 0,
    height: 32,
    paddingLeft: 10,
    paddingRight: 5,
    borderWidth: 1,
    borderRadius: 9,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    height: Platform.OS === "macos" ? 20 : 30,
    paddingVertical: 0,
    paddingHorizontal: 0,
    fontSize: 14,
    borderWidth: 0,
    backgroundColor: "transparent",
  },
  sections: {
    gap: 3,
    paddingHorizontal: 10,
    paddingBottom: 16,
  },
  sectionButton: {
    paddingHorizontal: 11,
    minHeight: 35,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: 11,
  },
  treeContent: { paddingHorizontal: 10, paddingBottom: 20 },
  treeSection: { marginBottom: 16 },
  sectionHeading: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingLeft: 10,
    paddingRight: 4,
    marginBottom: 5,
  },
  sectionLabel: {
    fontSize: 13,
    fontWeight: "500",
    marginBottom: 9,
    paddingHorizontal: 10,
  },
  emptyTree: {
    fontSize: 13,
    lineHeight: 20,
    paddingHorizontal: 10,
    paddingTop: 6,
  },
  smallButton: { width: 32, height: 32, borderRadius: 7 },
  sidebarFooter: {
    padding: 12,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerStatus: { position: "absolute", right: 16, bottom: 17 },
  titleSpace: { height: 44, alignItems: "flex-end", justifyContent: "center", paddingRight: 7 },
  resizer: { width: 8, marginLeft: -4, marginRight: -4, zIndex: 2, flexShrink: 0, alignItems: "center" },
  resizeLine: { width: StyleSheet.hairlineWidth, height: "100%" },
  workspace: { flex: 1, minWidth: 0, minHeight: 0 },
  tabBar: {
    flexDirection: "row",
    alignItems: "center",
    height: 44,
    flexShrink: 0,
    gap: 4,
  },
  chromeButton: { width: 36, height: 36, borderRadius: 7 },
  tabs: { flex: 1, minWidth: 0, minHeight: 43, alignItems: "center", flexDirection: "row", gap: 4 },
  documentTab: {
    minHeight: 33,
    paddingHorizontal: 11,
    maxWidth: 235,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    borderRadius: 8,
  },
  openTab: { paddingLeft: 0, paddingRight: 5, gap: 1 },
  tabSelect: {
    flexShrink: 1,
    minWidth: 0,
    minHeight: 31,
    paddingLeft: 10,
    paddingRight: 5,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  tabTitle: { flexShrink: 1, fontSize: 13, lineHeight: 19 },
  tabClose: { width: 24, height: 24, borderRadius: 5 },
  headerActions: {
    paddingLeft: 5,
    flexDirection: "row",
    alignItems: "center",
    paddingRight: 10,
  },
  content: { flex: 1, minWidth: 0, minHeight: 0 },
  searchPanel: { ...StyleSheet.absoluteFillObject },
});
