import { memo, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import {
  Keyboard,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type ViewProps,
  type ViewStyle,
} from "react-native";
import type { AppColors } from "./theme";
import type { NoteSummary } from "./types";
import type { AppPage, OpenDocumentTab } from "./navigation";
import { libraryOutline } from "./library";
import { SwipeScrollView } from "./SwipeActions";
import { NoteActions, type NoteCommands } from "./NoteActions";
import { Choice } from "./Controls";
import { DocumentPaneSize } from "./OpeningText";
import { Icon, IconButton, useListAction, webA11y } from "./Ui";

export interface DesktopShellProps {
  enabled: boolean;
  commands: NoteCommands;
  colors: AppColors;
  dark: boolean;
  notes: NoteSummary[];
  activePage: AppPage;
  selectedNoteId: string | null;
  documents: OpenDocumentTab[];
  onSelectPage: (page: AppPage) => void;
  onSelectNote: (noteId: string) => void;
  onCloseNote: (noteId: string) => void;
  onCreateNote: (parentId?: string) => void;
  onSearchOpen: () => void;
  onSearchClose: () => void;
  onSearchChange: (query: string) => void;
  searchOpen: boolean;
  searchQuery: string;
  loading?: boolean;
  children: ReactNode;
  headerActions?: ReactNode;
  footerStatus?: ReactNode;
  searchOverlay?: ReactNode;
}

const sectionTabs = {
  daily: ["calendar", "День"],
  profile: ["settings", "Настройки"],
  notes: ["file", "Библиотека"],
  tasks: ["list-checks", "Все задачи"],
  search: ["search", "Поиск"],
} as const;

const label = (note: NoteSummary) => note.title.trim() || "Без названия";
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
    const { entries, favorites, branches, collapsed } = useMemo(
      () => libraryOutline(notes, expansion),
      [notes, expansion],
    );
    const [limit, setLimit] = useState(60);
    function row(note: NoteSummary, depth = 0, tree = false): ReactNode {
      const nested = branches.get(note.id) ?? [];
      const expanded = !collapsed.has(note.id);
      const selected = selectedId === note.id;
      return (
        <NoteActions key={note.id} note={note} colors={colors} commands={commands} open={() => onSelect(note.id)}>
          {(control, canTap) => <View
            style={[
              styles.treeRow,
              {
                paddingLeft: tree ? Math.min(depth, 8) * 14 : 0,
                backgroundColor: selected ? colors.tool : "transparent",
              },
            ]}
          >
            {tree && nested.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${expanded ? "Свернуть" : "Развернуть"} ${label(note)}`}
                accessibilityState={{ expanded }}
                {...webA11y({ expanded })}
                onPress={() => { if (canTap()) onToggle(note.id, !expanded); }}
                style={styles.treeChevron}
              >
                <Icon name="chevron-right" size={14} rotate={expanded ? 90 : 0} color={colors.muted} />
              </Pressable>
            ) : tree ? (
              <View style={styles.treeChevron} />
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={label(note)}
              accessibilityState={{ selected }}
              {...webA11y({ selected })}
              testID={`${tree ? "note" : "desktop-favorite"}-${note.id}`}
              {...control}
              style={({ pressed }) => [styles.treeLink, { opacity: pressed ? 0.6 : 1 }]}
            >
              <Icon
                name={nested.length ? "folder" : note.task ? "circle-check" : "file"}
                size={18}
                color={selected ? colors.text : colors.muted}
              />
              <Text numberOfLines={1} style={[styles.treeText, { color: colors.text }]}>
                {label(note)}
              </Text>
            </Pressable>
          </View>}
        </NoteActions>
      );
    }
    return (
      <SwipeScrollView
        testID="desktop-note-tree"
        style={{ flex: 1 }}
        contentContainerStyle={styles.treeContent}
        keyboardShouldPersistTaps="handled"
      >
        {favorites.length > 0 && (
          <View style={styles.treeSection}>
            <Text style={[styles.sectionLabel, { color: colors.muted }]}>Избранное</Text>
            {favorites.slice(0, limit).map((note) => row(note))}
            {favorites.length > limit && (
              <Choice colors={colors} label="Показать ещё" onPress={() => setLimit((n) => n + 60)} />
            )}
          </View>
        )}
        <View style={styles.treeSection}>
          <View style={styles.sectionHeading}>
            <Text style={[styles.sectionLabel, { color: colors.muted, marginBottom: 0 }]}>Мои заметки</Text>
            <IconButton
              colors={colors}
              name="square-pen"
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
              {entries.slice(0, limit).map((entry) => row(entry.note, entry.depth, true))}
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
            entry.task === next.task && entry.favorite === next.favorite
          );
        }))),
);

export function DesktopShell({
  commands,
  colors,
  dark,
  notes,
  activePage,
  selectedNoteId,
  documents,
  onSelectPage,
  onSelectNote,
  onCloseNote,
  onCreateNote,
  onSearchOpen,
  onSearchClose,
  onSearchChange,
  searchOpen,
  searchQuery,
  enabled,
  loading = false,
  children,
  headerActions,
  footerStatus,
  searchOverlay,
}: DesktopShellProps) {
  const { width } = useWindowDimensions();
  const compact = width < 900;
  const [collapsed, setCollapsed] = useState(false);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(272);
  const [pane, setPane] = useState<{ width: number; height: number }>();
  const [expansion, setExpansion] = useState<Map<string, boolean>>(new Map());
  const widthRef = useRef(sidebarWidth);
  widthRef.current = sidebarWidth;
  const dragStart = useRef(272);
  const pointerResize = useRef<{ id: number; x: number; width: number } | null>(null);
  const search = useRef<TextInput>(null);
  const tabScroll = useRef<ScrollView>(null);
  const tabPositions = useRef<Record<string, number>>({});
  // Search temporarily reveals a hidden sidebar without overwriting the preference.
  const shown = enabled && (searchOpen || (compact ? overlayOpen : !collapsed));
  const [sectionIcon, sectionTitle] = sectionTabs[searchOpen ? "search" : activePage];
  useEffect(() => {
    if (!compact || selectedNoteId) setOverlayOpen(false);
  }, [compact, selectedNoteId]);
  useEffect(() => {
    if (!shown || compact) pointerResize.current = null;
  }, [shown, compact]);
  useEffect(() => {
    if (!searchOpen) return;
    if (shown) search.current?.focus();
  }, [searchOpen, shown, compact]);
  useEffect(() => {
    const x = !searchOpen && selectedNoteId ? tabPositions.current[selectedNoteId] : 0;
    if (x !== undefined) tabScroll.current?.scrollTo({ x: Math.max(0, x - 36), animated: false });
  }, [selectedNoteId, searchOpen]);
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
    if (compact) setOverlayOpen(false);
  };
  const selectNote = (id: string) => {
    search.current?.blur();
    onSearchClose();
    onSelectNote(id);
    if (compact) setOverlayOpen(false);
  };
  const createNote = () => {
    search.current?.blur();
    onSearchClose();
    onCreateNote();
    if (compact) setOverlayOpen(false);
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
  const toggleSidebar = () => {
    if (shown && searchOpen) closeSearch();
    if (compact) setOverlayOpen(!shown);
    else setCollapsed(shown);
  };
  const openSearch = onSearchOpen;
  const sidebar = (
    <View
      style={[
        styles.sidebar,
        {
          width: Math.min(sidebarWidth, width - 48),
          backgroundColor: colors.surface,
          borderRightColor: colors.line,
        },
      ]}
    >
      <View style={styles.searchRow}>
        <View
          style={[
            styles.searchBox,
            {
              backgroundColor: colors.tool,
              borderColor: searchOpen ? colors.muted : colors.line,
            },
          ]}
        >
          <Icon name="search" size={17} color={colors.muted} />
          <TextInput
            ref={search}
            testID="desktop-search-input"
            accessibilityLabel="Поиск заметок"
            placeholder="Найти…"
            placeholderTextColor={colors.muted}
            value={searchQuery}
            onFocus={onSearchOpen}
            onChangeText={onSearchChange}
            onKeyPress={(event) => {
              if (event.nativeEvent.key === "Escape") closeSearch();
            }}
            style={[
              styles.searchInput,
              { color: colors.text },
              Platform.OS === "web" ? ({ outlineStyle: "none" } as unknown as ViewStyle) : {},
            ]}
          />
          {searchOpen && (
            <IconButton
              colors={colors}
              name="x"
              label="Закрыть поиск"
              testID="desktop-close-search"
              onPress={closeSearch}
              style={styles.searchClose}
            />
          )}
        </View>
        {compact && (
          <IconButton
            colors={colors}
            name="panel-left"
            label="Скрыть боковую панель"
            onPress={toggleSidebar}
            style={styles.smallButton}
          />
        )}
      </View>
      {compact && searchOpen ? (
        <View style={{ flex: 1, minHeight: 0 }}>{searchOverlay}</View>
      ) : (
        <>
          <View style={styles.sections}>
            {(
              [
                ["daily", "Daily Inbox", "inbox"],
                ["tasks", "Задачи", "circle-check"],
                ["notes", "Заметки", "layers"],
              ] as const
            ).map(([page, text, icon]) => (
              <Pressable
                key={page}
                accessibilityRole="button"
                accessibilityLabel={text}
                accessibilityState={{
                  selected: !searchOpen && activePage === page,
                }}
                {...webA11y({ selected: !searchOpen && activePage === page })}
                testID={`nav-${page}`}
                onPress={() => selectPage(page)}
                style={({ pressed }) => [
                  styles.sectionButton,
                  {
                    backgroundColor: !searchOpen && activePage === page ? colors.tool : "transparent",
                    opacity: pressed ? 0.6 : 1,
                  },
                ]}
              >
                <Icon name={icon} size={19} color={colors.text} />
                <Text style={[styles.sectionText, { color: colors.text }]}>{text}</Text>
              </Pressable>
            ))}
          </View>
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
        </>
      )}
      <View style={[styles.sidebarFooter, { borderTopColor: colors.line }]}>
        <Pressable
          testID="nav-profile"
          accessibilityRole="button"
          accessibilityLabel="Настройки"
          accessibilityState={{ selected: !searchOpen && activePage === "profile" }}
          {...webA11y({ selected: !searchOpen && activePage === "profile" })}
          onPress={() => selectPage("profile")}
          style={({ pressed }) => [
            styles.footerLink,
            {
              opacity: pressed ? 0.6 : 1,
              backgroundColor: activePage === "profile" ? colors.tool : "transparent",
            },
          ]}
        >
          <Icon name="settings" size={19} color={colors.text} />
          <Text style={[styles.treeText, { color: colors.text }]}>Настройки</Text>
        </Pressable>
        {footerStatus && <View style={styles.footerStatus}>{footerStatus}</View>}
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
    <View testID={enabled ? "desktop-shell" : undefined} style={[styles.root, { backgroundColor: colors.background }]}>
      {!compact && shown && sidebar}
      {!compact && shown && (
        <View
          testID="desktop-sidebar-resizer"
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Ширина боковой панели"
          accessibilityValue={{
            min: 224,
            max: 360,
            now: sidebarWidth,
            ...(Platform.OS === "macos" ? { text: String(Math.round(sidebarWidth)) } : {}),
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
              : {},
          ]}
        >
          <View style={[styles.resizeLine, { backgroundColor: colors.line }]} />
        </View>
      )}
      <View
        style={styles.workspace}
        pointerEvents={compact && shown ? "none" : "auto"}
        accessibilityElementsHidden={compact && shown}
        importantForAccessibility={compact && shown ? "no-hide-descendants" : "auto"}
        {...webA11y({ hidden: compact && shown })}
      >
        {enabled && <View
          style={[
            styles.tabBar,
            {
              borderBottomColor: colors.line,
              backgroundColor: colors.background,
            },
          ]}
        >
          <IconButton
            colors={colors}
            name="panel-left"
            label={shown ? "Скрыть боковую панель" : "Показать боковую панель"}
            testID="desktop-toggle-sidebar"
            onPress={toggleSidebar}
            active={shown}
            style={styles.chromeButton}
          />
          {!shown && (
            <IconButton
              colors={colors}
              name="search"
              label="Поиск"
              testID="desktop-open-search"
              onPress={openSearch}
              style={styles.chromeButton}
            />
          )}
          {(!shown || compact) && (
            <IconButton
              name="inbox"
              label="Daily Inbox"
              testID={!shown ? "nav-daily" : undefined}
              colors={colors}
              onPress={() => selectPage("daily")}
              style={styles.chromeButton}
              active={!searchOpen && !selectedNoteId && activePage === "daily"}
            />
          )}
          <ScrollView
            ref={tabScroll}
            horizontal
            showsHorizontalScrollIndicator={false}
            accessibilityRole={Platform.OS === "web" ? "tablist" : undefined}
            accessibilityLabel="Открытые страницы"
            contentContainerStyle={styles.tabs}
            style={styles.tabScroll}
            keyboardShouldPersistTaps="handled"
          >
            {(searchOpen || !selectedNoteId) && (
              <View style={[styles.documentTab, { borderBottomColor: colors.accent }]}>
                <Icon name={sectionIcon} color={colors.muted} size={18} />
                <Text testID="desktop-section-title" style={[styles.tabTitle, { color: colors.text }]}>
                  {sectionTitle}
                </Text>
              </View>
            )}
            {documents.map((document) => {
              const active = !searchOpen && selectedNoteId === document.noteId;
              const title = document.title.trim() || "Без названия";
              return (
                <View
                  key={document.noteId}
                  onLayout={(event) => {
                    tabPositions.current[document.noteId] = event.nativeEvent.layout.x;
                    if (active)
                      tabScroll.current?.scrollTo({
                        x: Math.max(0, event.nativeEvent.layout.x - 36),
                        animated: false,
                      });
                  }}
                  style={[
                    styles.documentTab,
                    styles.openTab,
                    {
                      borderBottomColor: active ? colors.text : "transparent",
                      backgroundColor: active ? colors.tool : "transparent",
                    },
                  ]}
                >
                  <Pressable
                    accessibilityRole={Platform.OS === "web" ? "tab" : "button"}
                    accessibilityLabel={title}
                    accessibilityState={{ selected: active }}
                    {...webA11y({ selected: active })}
                    testID={`desktop-tab-${document.noteId}`}
                    onPress={() => selectNote(document.noteId)}
                    style={styles.tabSelect}
                  >
                    <Icon name={document.daily ? "calendar" : "file"} size={18} color={colors.text} />
                    <Text numberOfLines={1} style={[styles.tabTitle, { color: colors.text }]}>
                      {title}
                    </Text>
                  </Pressable>
                  <IconButton
                    colors={colors}
                    name="x"
                    label={`Закрыть вкладку ${title}`}
                    testID={`desktop-close-tab-${document.noteId}`}
                    onPress={() => onCloseNote(document.noteId)}
                    style={styles.tabClose}
                  />
                </View>
              );
            })}
            <IconButton
              colors={colors}
              name="plus"
              label="Новая заметка"
              testID="desktop-new-tab"
              disabled={loading}
              onPress={createNote}
              style={styles.chromeButton}
            />
          </ScrollView>
          {!searchOpen && headerActions && <View style={styles.headerActions}>{headerActions}</View>}
        </View>}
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
        {searchOpen && !compact && (
          <View
            testID="desktop-search-panel"
            style={[styles.searchPanel, { backgroundColor: colors.background }]}
          >
            {searchOverlay}
          </View>
        )}
      </View>
      {compact && shown && (
        <View style={styles.overlay}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Закрыть боковую панель"
            onPress={() => {
              if (searchOpen) closeSearch();
              setOverlayOpen(false);
            }}
            style={[StyleSheet.absoluteFill, { backgroundColor: dark ? "#0008" : "#0003" }]}
          />
          {sidebar}
        </View>
      )}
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
    minHeight: 68,
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  searchBox: {
    flex: 1,
    minWidth: 0,
    height: 38,
    paddingLeft: 10,
    paddingRight: 5,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 9,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    height: 36,
    paddingVertical: 0,
    paddingHorizontal: 0,
    fontSize: 14,
    borderWidth: 0,
    backgroundColor: "transparent",
  },
  searchClose: { height: 30, width: 30, borderRadius: 6 },
  sections: {
    gap: 3,
    paddingHorizontal: 12,
    paddingBottom: 20,
  },
  sectionButton: {
    paddingHorizontal: 13,
    minHeight: 38,
    borderRadius: 9,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: 11,
  },
  sectionText: { fontSize: 14, fontWeight: "500" },
  treeContent: { paddingHorizontal: 10, paddingBottom: 20 },
  treeSection: { marginBottom: 23 },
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
  treeRow: {
    minHeight: 34,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 6,
  },
  treeChevron: {
    width: 20,
    height: 34,
    justifyContent: "center",
    alignItems: "center",
  },
  treeLink: {
    flex: 1,
    minWidth: 0,
    minHeight: 34,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingVertical: 5,
    paddingHorizontal: 9,
  },
  treeText: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20 },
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
  footerLink: {
    flexDirection: "row",
    gap: 10,
    alignItems: "center",
    minHeight: 38,
    borderRadius: 7,
    paddingHorizontal: 9,
  },
  footerStatus: { paddingHorizontal: 9, paddingTop: 8, paddingBottom: 3 },
  resizer: { width: 6, flexShrink: 0, alignItems: "center" },
  resizeLine: { width: StyleSheet.hairlineWidth, height: "100%" },
  workspace: { flex: 1, minWidth: 0, minHeight: 0 },
  tabBar: {
    flexDirection: "row",
    alignItems: "center",
    height: 53,
    flexShrink: 0,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingLeft: 6,
    gap: 4,
  },
  chromeButton: { width: 36, height: 36, borderRadius: 7 },
  tabScroll: { flex: 1, minWidth: 0 },
  tabs: { minHeight: 52, alignItems: "center", flexDirection: "row" },
  documentTab: {
    minHeight: 52,
    paddingHorizontal: 14,
    maxWidth: 235,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    borderBottomWidth: 2,
  },
  openTab: { paddingLeft: 0, paddingRight: 5, gap: 1 },
  tabSelect: {
    minWidth: 90,
    maxWidth: 196,
    minHeight: 50,
    paddingLeft: 14,
    paddingRight: 5,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  tabTitle: { flexShrink: 1, fontSize: 14, lineHeight: 20 },
  tabClose: { width: 27, height: 29, borderRadius: 5 },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    paddingRight: 10,
  },
  content: { flex: 1, minWidth: 0, minHeight: 0 },
  searchPanel: { position: "absolute", top: 53, bottom: 0, left: 0, right: 0 },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 30,
    flexDirection: "row",
  },
});
