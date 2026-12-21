import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import {
  Appearance,
  ActivityIndicator,
  Keyboard,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { appColors, useAppColorScheme, type AppColors } from "./theme";
import { useDeviceActions } from "./useDeviceActions";
import { localDateKey, validDateKey } from "./daily";
import { brandCopy } from "../../design/copy";
import { ConfirmNoteDeletion, NoteActions, type NoteCommands } from "./NoteActions";
import { SwipeGroup, SwipeScrollView } from "./SwipeActions";
import { CollapsingRows, RemovedRows } from "./CollapsingRows";
import { Icon, IconButton, useListAction, webA11y } from "./Ui";
import type { DoompileAppProps, NoteSummary, SaveStatus } from "./types";
import type { AppPage } from "./navigation";
import { DesktopShell } from "./DesktopShell";
import { MobileNavigation } from "./MobileNavigation";
import { MobilePageTransition } from "./MobilePageTransition";
import { AgenticSearchSettings } from "./AgenticSearchSettings";
import { dayLabel, libraryOutline, noteTree, normalize } from "./library";
import { Choice, controls, Field, LibraryHeader, SheetHost } from "./Controls";
import { agenticSearchProviderLabel } from "./agentic-search";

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
  return (
    <View
      testID={testID}
      accessible
      accessibilityLabel={text}
      accessibilityLiveRegion="polite"
      style={s.status}
    >
      {status === "saving" ? (
        <ActivityIndicator size="small" color={colors.muted} />
      ) : (
        <Icon
          name={status === "saved" ? "circle-check" : "refresh-cw"}
          color={status === "error" ? colors.danger : colors.muted}
          size={compact ? 21 : 15}
        />
      )}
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
  const { entries, ordinary, favorites, branches, collapsed } = useMemo(
    () => libraryOutline(props.notes, expanded),
    [props.notes, expanded],
  );
  const [limit, setLimit] = useState(60);
  function row(note: NoteSummary, level = 0, tree = false) {
    const nested = branches.get(note.id) ?? [];
    const open = !collapsed.has(note.id);
    return (
      <NoteActions key={note.id} note={note} colors={colors} commands={commands} open={() => props.onSelect(note.id)}>
        {(control, canTap) => <View style={[s.noteRow, { paddingLeft: tree ? Math.min(level, 5) * 18 : 0 }]}>
          {tree && nested.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${open ? "Свернуть" : "Развернуть"} ${title(note)}`}
              accessibilityState={{ expanded: open }}
              {...webA11y({ expanded: open })}
              onPress={() => { if (canTap()) setExpanded((old) => new Map(old).set(note.id, !open)); }}
              style={s.expand}
            >
              <Icon name="chevron-right" color={colors.muted} size={17} rotate={open ? 90 : 0} />
            </Pressable>
          ) : tree ? (
            <View style={s.expand} />
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={title(note)}
            testID={`note-${note.id}`}
            {...control}
            style={({ pressed }) => [s.noteLink, { opacity: pressed ? 0.5 : 1 }]}
          >
            <Icon
              name={nested.length ? "folder" : note.favorite && !tree ? "pin" : note.task ? "circle-check" : "file"}
              color={colors.muted}
              size={22}
            />
            <Text numberOfLines={2} style={[s.noteTitle, { color: colors.text }]}>
              {title(note)}
            </Text>
          </Pressable>
        </View>}
      </NoteActions>
    );
  }
  const sections = [
    { id: "favorites", label: "Избранное", notes: favorites },
    { id: "recent", label: "Недавние", notes: ordinary.slice(0, 5) },
    { id: "all", label: "Мои заметки", notes: entries.map((entry) => entry.note) },
  ].filter(
    (section) =>
      section.id === "all" || (section.id === "recent" ? ordinary.length > 5 : section.notes.length > 0),
  );
  return (
    <View style={s.notesPage}>
      <LibraryHeader
        colors={colors} title="Заметки" createLabel="Новая заметка" testID="create-note"
        disabled={props.loading} create={() => props.onCreate()} />
      <SwipeScrollView testID="note-list" contentContainerStyle={s.noteContent}>
        {props.loading ? (
          <Text style={{ color: colors.muted }}>Загружаем заметки…</Text>
        ) : ordinary.length === 0 ? (
          <View style={s.empty}>
            <Icon name="file" size={36} color={colors.muted} />
            <Text style={[s.emptyTitle, { color: colors.text }]}>Здесь будут твои заметки</Text>
            <Text style={[s.emptyBody, { color: colors.muted }]}>Нажми «+» вверху, чтобы создать заметку.</Text>
          </View>
        ) : (
          sections.map((section) => (
            <View key={section.id} style={s.noteSection}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={section.label}
                accessibilityState={{ expanded: !closed.has(section.id) }}
                {...webA11y({ expanded: !closed.has(section.id) })}
                onPress={() => toggle(section.id, setClosed)}
                style={s.sectionLabel}
              >
                <Text style={{ color: colors.muted, fontSize: 15 }}>{section.label}</Text>
                <Icon
                  name="chevron-right"
                  color={colors.muted}
                  size={16}
                  rotate={closed.has(section.id) ? 0 : 90}
                />
              </Pressable>
              {!closed.has(section.id) &&
                (section.notes.length ? (
                  <>
                    <CollapsingRows>{section.notes
                      .slice(0, limit)
                      .map((n, i) =>
                        row(n, section.id === "all" ? entries[i].depth : 0, section.id === "all"),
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
            </View>
          ))
        )}
        {props.saveStatus === "offline" && (
          <Text style={[s.offline, { color: colors.muted }]}>{statusText(props.saveStatus, props.statusLabel)}</Text>
        )}
      </SwipeScrollView>
    </View>
  );
}
export function DoompileApp(props: DoompileAppProps) {
  const system = useAppColorScheme();
  const [override, setOverride] = useState<boolean | null>(null);
  const dark = props.dark ?? override ?? system === "dark";
  const colors = appColors(dark);
  const { width } = useWindowDimensions();
  const desktop = Platform.OS === "macos" || (Platform.OS === "web" && width >= 900);
  const [page, setPage] = useState<AppPage>("daily");
  const [agenticSearchOpen, setAgenticSearchOpen] = useState(false);
  const [menu, setMenu] = useState<false | { requestDelete: () => void; add?: boolean }>(false);
  const noteTrail = useRef<string[]>([]);
  const [deletion, setDeletion] = useState<{ note: NoteSummary; remove: DoompileAppProps["onDelete"] }>();
  const [move, setMove] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [expandedDraft, setExpandedDraft] = useState(false);
  const [moveQuery, setMoveQuery] = useState("");
  const [moveLimit, setMoveLimit] = useState(40);
  const { searchOpen, setSearchOpen } = props;
  const [searchQuery, setSearchQuery] = useState("");
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [closedSections, setClosedSections] = useState<Set<string>>(new Set());
  const [expandedNotes, setExpandedNotes] = useState<Map<string, boolean>>(new Map());
  const routeSelect = useRef(props.onSelect);
  const selected = props.selectedNote;

  useEffect(() => {
    routeSelect.current = props.onSelect;
  }, [props.onSelect]);
  useEffect(() => {
    setMenu(false);
    setMove(false);
    if (!selected || desktop) noteTrail.current = [];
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
    noteTrail.current = [];
    Keyboard.dismiss();
    props.onSelect(null);
    setPage(next);
    setAgenticSearchOpen(false);
    setMenu(false);
    setMove(false);
    setFresh(false);
    setSearchOpen(false);
  };
  useEffect(() => {
    if (Platform.OS !== "ios" && Platform.OS !== "macos") return;
    const openAgenticSearch = (url: string | null) => {
      if (url !== "doompile://settings/agentic-search") return;
      Keyboard.dismiss();
      routeSelect.current(null);
      setPage("profile");
      setAgenticSearchOpen(true);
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
    if (!followLink) noteTrail.current = [];
    Keyboard.dismiss();
    setFresh(false);
    setMenu(false);
    setSearchOpen(false);
    props.onSelect(id);
  };
  const create = (parentId?: string) => {
    setFresh(true);
    setSearchOpen(false);
    setMenu(false);
    props.onCreate(parentId);
  };
  // Only in-document navigation pushes a mobile back step. Opening a note
  // from search, the library or Daily still goes straight back to that page.
  const follow = (id?: string) => {
    if (!selected) return;
    if (!desktop) {
      const trail = noteTrail.current;
      const previous = id ? trail.indexOf(id) : -1;
      noteTrail.current = previous >= 0 ? trail.slice(0, previous) : [...trail, selected.id];
    }
    if (id) select(id, true);
    else create(selected.id);
  };
  const goBack = () => {
    while (noteTrail.current.length) {
      const id = noteTrail.current.pop()!;
      if (id !== selected?.id && props.notes.some((item) => item.id === id)) return select(id, true);
    }
    changePage(page);
  };
  const visibleIds = [...new Set([...openIds, ...(selected ? [selected.id] : [])])];
  const openNotes = visibleIds.flatMap((id) => {
    const note = props.notes.find((item) => item.id === id) ?? (selected?.id === id ? selected : null);
    return note ? [note] : [];
  });
  const closeDocument = (id: string) => {
    const index = visibleIds.indexOf(id);
    const remaining = visibleIds.filter((value) => value !== id);
    setOpenIds(remaining);
    if (selected?.id === id) {
      const next = remaining[Math.min(Math.max(0, index), remaining.length - 1)];
      if (next) select(next);
      else changePage("daily");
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
  const confirmDelete = () => {
    if (!deletion) return false;
    const id = deletion.note.id;
    const index = visibleIds.indexOf(id);
    const remaining = visibleIds.filter((value) => value !== id);
    if (id === props.recordingNoteId || deletion.remove(id) === false) return false;
    setDeletion(undefined);
    setOpenIds(remaining);
    setMenu(false);
    if (desktop && !searchOpen && selected?.id === id) {
      const next = remaining[Math.min(Math.max(0, index), remaining.length - 1)];
      if (next) select(next);
      else changePage("daily");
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
  const capturePrompt = useDeviceActions(Boolean(props.shortcutsReady), (action, text) => {
    if (action === "search") {
      openSearch();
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
  const pinRow = useListAction((id: string, favorite: boolean) => props.onMetadata?.(id, { favorite }));
  const child = useListAction((id: string) => create(id));
  const makeTask = useListAction((id: string) => props.onMakeTask?.(id));
  const commands: NoteCommands = useMemo(() => ({
    prepareDelete, pin: pinRow, child, asTask: props.onMakeTask ? makeTask : undefined,
  }), [prepareDelete, pinRow, child, makeTask, Boolean(props.onMakeTask)]);
  const pageProps = { ...props, onSelect: select, onCreate: create };
  const searchResults = searchOpen
    ? props.renderSearch?.({ dark, query: searchQuery, onOpen: select, commands })
    : null;
  const noteContext =
    selected && !props.renderHistory
      ? props.renderNoteContext?.({
          dark,
          onOpen: select,
          onDay: (date) => {
            props.onDay?.(date);
            changePage("daily");
          },
        })
      : null;
  const renderPage = (which: AppPage, active = true) => {
    if (which === "notes") {
      return desktop ? (
        props.renderSearch?.({
          dark,
          query: "",
          onOpen: select,
          browse: true,
          commands,
          onCreate: props.loading ? undefined : () => create(),
        })
      ) : (
        <Notes
          commands={commands}
          props={pageProps}
          colors={colors}
          closed={closedSections}
          setClosed={setClosedSections}
          expanded={expandedNotes}
          setExpanded={setExpandedNotes}
        />
      );
    }
    if (which === "daily")
      return props.renderDaily?.({
        dark,
        onOpen: select,
        onOpenDraft: (id) => { select(id); setFresh(true); },
        onExpandedChange: setExpandedDraft,
        onTasks: () => changePage("tasks"),
        desktop,
        active: active && !searchOpen,
      });
    if (which === "tasks")
      return props.renderTasks?.({ dark, active: active && !searchOpen, onOpen: select });
    if (agenticSearchOpen && props.agenticSearch)
      return (
        <AgenticSearchSettings
          controls={props.agenticSearch}
          colors={colors}
          onBack={() => setAgenticSearchOpen(false)}
        />
      );
    return (
      <ScrollView contentContainerStyle={s.profile}>
        <View style={[controls.row, { justifyContent: "space-between" }]}>
          <Text style={[s.pageTitle, { color: colors.text }]}>Профиль</Text>
        </View>
        <Text style={[s.profileLabel, { color: colors.muted }]}>Оформление</Text>
        <View style={s.setting}>
          <View style={s.settingName}>
            <Icon name={dark ? "moon" : "sun"} color={colors.text} />
            <Text style={{ color: colors.text, fontSize: 17 }}>Тёмная тема</Text>
          </View>
          <Switch
            testID="theme-toggle"
            accessibilityLabel="Тёмная тема"
            value={dark}
            onValueChange={changeTheme}
            trackColor={{ false: colors.line, true: colors.accent }}
            thumbColor={colors.text}
            {...(Platform.OS === "web" ? { activeThumbColor: colors.text } : {})}
          />
        </View>
        <Pressable accessibilityRole="button" onPress={() => changeTheme(null)} style={s.systemTheme}>
          <Text style={{ color: colors.muted, fontSize: 14 }}>Как в системе</Text>
        </Pressable>
        {props.agenticSearch && (
          <>
            <Text style={[s.profileLabel, { color: colors.muted }]}>Safari</Text>
            <Pressable
              testID="agentic-search-open"
              accessibilityRole="button"
              onPress={() => setAgenticSearchOpen(true)}
              style={({ pressed }) => [s.setting, { gap: 12, opacity: pressed ? 0.55 : 1 }]}
            >
              <View style={[s.settingName, { flex: 1 }]}>
                <Icon name="search" color={colors.text} />
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={{ color: colors.text, fontSize: 17 }}>{brandCopy.agenticSearch}</Text>
                  <Text
                    testID="agentic-search-current-provider"
                    style={{ color: colors.muted, fontSize: 13 }}
                  >
                    {agenticSearchProviderLabel(props.agenticSearch.provider)}
                  </Text>
                </View>
              </View>
              <Icon name="chevron-right" color={colors.muted} size={18} />
            </Pressable>
          </>
        )}
        {props.renderReminders?.({ dark })}
        <Text style={[s.profileLabel, { color: colors.muted }]}>Хранение заметок</Text>
        {props.renderSync?.({ dark, onOpen: select }) ?? (
          <>
            <Status status={props.saveStatus} label={props.statusLabel} colors={colors} testID="profile-save-status" />
            {props.onRetry && (
              <MenuItem colors={colors} icon="refresh-cw" label="Синхронизировать" onPress={props.onRetry} />
            )}
          </>
        )}
        {props.renderTrash?.({ dark })}
        {props.renderTransfers?.({ dark })}
        <Text style={[s.profileLabel, { color: colors.muted, marginTop: 42 }]}>Doompile</Text>
        <Text style={{ color: colors.muted, fontSize: 13 }}>{brandCopy.motto}</Text>
      </ScrollView>
    );
  };
  function parents() {
    if (!selected || !move) return [];
    const { branches, ordinary } = noteTree(props.notes, new Set());
    const excluded = new Set([selected.id]);
    for (const id of excluded) for (const child of branches.get(id) ?? []) excluded.add(child.id);
    return ordinary.filter(
      (note) => !excluded.has(note.id) && normalize(title(note)).includes(normalize(moveQuery)),
    );
  }
  const targets = parents();
  const noteActions = selected ? (
    <>
      <Status
        colors={colors}
        status={props.saveStatus}
        label={props.statusLabel}
        compact
        testID={desktop ? "document-save-status" : "save-status"}
      />
      {!selected.dailyDate && (
        <IconButton name="pin" label={selected.favorite ? "Открепить" : "Закрепить"} colors={colors}
          active={selected.favorite} iconColor={selected.favorite ? colors.accent : colors.muted}
          testID="pin-document" onPress={() => pinRow(selected.id, !selected.favorite)} />
      )}
      {!selected.dailyDate && props.onAddToNote && (
        <IconButton name="plus" label="Добавить в заметку" colors={colors} testID="note-add"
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
        testID="note-more"
        active={!!menu && !menu.add}
        onPress={() => {
          Keyboard.dismiss();
          setMenu(menu && !menu.add ? false : { requestDelete: prepareDelete(selected.id) });
        }}
      />
    </>
  ) : null;
  const noteMenu =
    selected && menu ? (
      <View
        style={[
          s.menu,
          desktop && { top: 52 },
          { backgroundColor: colors.surface, borderColor: colors.line },
        ]}
      >
        <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 400 }}>
          {menu.add ? (
            <>
              <MenuItem colors={colors} icon="tag" label="Свойство" testID="note-add-property"
                onPress={() => { setMenu(false); props.onAddToNote?.(selected.id, "property"); }} />
              <MenuItem colors={colors} icon="circle-check" label="Новая задача" testID="note-add-task"
                onPress={() => { setMenu(false); props.onAddToNote?.(selected.id, "task"); }} />
              <MenuItem colors={colors} icon="file-text" label="Дочерняя заметка" testID="note-add-child"
                onPress={() => follow()} />
            </>
          ) : move ? (
            <>
              <MenuItem colors={colors} icon="arrow-left" label="Назад" onPress={() => setMove(false)} />
              <MenuItem
                colors={colors}
                icon="file"
                label="В корень заметок"
                onPress={() => {
                  props.onMetadata?.(selected.id, { parentId: null });
                  setMenu(false);
                }}
              />
              <Field
                colors={colors}
                autoCorrect={false}
                accessibilityLabel="Найти родительскую заметку"
                placeholder="Найти заметку"
                value={moveQuery}
                onChangeText={setMoveQuery}
              />
              {targets.slice(0, moveLimit).map((note) => (
                <MenuItem
                  key={note.id}
                  colors={colors}
                  icon="folder"
                  label={title(note)}
                  onPress={() => {
                    props.onMetadata?.(selected.id, { parentId: note.id });
                    setMenu(false);
                  }}
                />
              ))}
              {targets.length > moveLimit && (
                <Choice colors={colors} label="Показать ещё" onPress={() => setMoveLimit((n) => n + 60)} />
              )}
            </>
          ) : (
            <>
              <Status
                colors={colors}
                status={props.saveStatus}
                label={props.statusLabel}
                testID="menu-save-status"
              />
              <View style={{ height: 10 }} />
              {selected.dailyDate && props.onAddToNote && (
                <MenuItem colors={colors} icon="tag" label="Добавить свойство" testID="note-add-property"
                  onPress={() => { setMenu(false); props.onAddToNote?.(selected.id, "property"); }} />
              )}
              {props.onPhoto && (
                <MenuItem
                  colors={colors}
                  icon="image-plus"
                  label="Добавить фото"
                  testID="note-add-photo"
                  onPress={() => {
                    setMenu(false);
                    props.onPhoto?.(selected.id);
                  }}
                />
              )}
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
                    icon="pin"
                    label={selected.favorite ? "Убрать из избранного" : "В избранное"}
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
                    onPress={() => {
                      setMoveQuery("");
                      setMoveLimit(40);
                      setMove(true);
                    }}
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
  const mobileBar = !desktop && selected && !props.renderHistory && (
    <View style={[s.editorBar, { paddingHorizontal: width < 600 ? 14 : 28 }]}>
      <IconButton
        colors={colors}
        name="arrow-left"
        label="Назад"
        testID="back-to-notes"
        onPress={goBack}
      />
      {selected.dailyDate && (
        <Text testID="document-day" accessibilityRole="header" numberOfLines={1}
          style={{ color: colors.text, flexShrink: 1, fontWeight: "600", fontSize: 16, lineHeight: 22 }}>
          {title(selected)}
        </Text>
      )}
      <View style={s.editorStatus}>{noteActions}</View>
    </View>
  );
  const immersive = !selected && page === "daily" && expandedDraft && !searchOpen;
  // Keep the text controls, iframe and scroll view in the same React tree as a
  // browser window crosses 900 px. Only the surrounding navigation changes.
  const workspace = (
    <View style={s.page}>
      {!desktop && !immersive && (!selected || searchOpen) && (
        <View style={s.headerWidth}>
          <MobileNavigation
            page={page}
            onChange={changePage}
            colors={colors}
            searchOpen={searchOpen}
            searchQuery={searchQuery}
            onSearchOpen={openSearch}
            onSearchClose={closeSearch}
            onSearchChange={setSearchQuery}
          />
        </View>
      )}
      <View style={s.document}>
        {(desktop ? openNotes : selected ? [selected] : []).map((note) => {
          const active = selected?.id === note.id;
          const history = active && props.renderHistory;
          const interactive = active && !searchOpen;
          return (
            <View
              key={note.id}
              testID={desktop ? `document-pane-${note.id}` : undefined}
              style={[s.documentPane, !active && s.hiddenPane]}
              pointerEvents={interactive ? "auto" : "none"}
              accessibilityElementsHidden={!interactive}
              importantForAccessibility={interactive ? "auto" : "no-hide-descendants"}
              {...webA11y({ hidden: !interactive })}
              {...(Platform.OS === "web" && { inert: !interactive })}
            >
              {(desktop || !history) && (
                <View
                  style={[s.document, history && s.hiddenPane]}
                  pointerEvents={history ? "none" : "auto"}
                  accessibilityElementsHidden={Boolean(history)}
                  importantForAccessibility={history ? "no-hide-descendants" : "auto"}
                  {...webA11y({ hidden: Boolean(history) })}
                >
                  {mobileBar}
                  {active && noteContext}
                  <View style={s.document}>
                    {props.renderEditor({
                      noteId: note.id,
                      onRelated: follow,
                      onChild: () => follow(),
                      dark,
                      autoFocus: fresh && active,
                      active: interactive && !history,
                      desktop,
                    })}
                  </View>
                </View>
              )}
              {history ? props.renderHistory!({ dark }) : null}
            </View>
          );
        })}
        {!selected && (
          <MobilePageTransition page={page} desktop={desktop} interactive={!searchOpen} renderPage={renderPage} />
        )}
        {!desktop && searchOpen && (
          <View testID="search-page" style={[s.searchOverlay, { backgroundColor: colors.background }]}>
            {searchResults}
          </View>
        )}
      </View>
    </View>
  );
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
      <RemovedRows.Provider value={props.removedRows}>
      <SwipeGroup route={searchOpen ? "search" : selected?.id ?? page}>
      <SheetHost>
        {Platform.OS === "ios" ? workspace : (
          <DesktopShell
            enabled={desktop && !immersive}
            commands={commands}
            colors={colors}
            dark={dark}
            notes={props.notes}
            activePage={selected ? (selected.dailyDate ? "daily" : selected.task ? "tasks" : "notes") : page}
            selectedNoteId={selected?.id ?? null}
            documents={openNotes.map((note) => ({ noteId: note.id, title: title(note), daily: !!note.dailyDate }))}
            onSelectPage={changePage}
            onSelectNote={select}
            onCloseNote={closeDocument}
            onCreateNote={create}
            searchOpen={desktop && searchOpen}
            searchQuery={searchQuery}
            onSearchOpen={openSearch}
            onSearchClose={closeSearch}
            onSearchChange={setSearchQuery}
            headerActions={noteActions}
            footerStatus={<Status colors={colors} status={props.saveStatus} label={props.statusLabel} />}
            searchOverlay={searchResults}
            loading={props.loading}
          >
            {workspace}
          </DesktopShell>
        )}
        {props.renderRecording?.({ dark })}
        {feedback}
        {noteMenu && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Закрыть меню"
            onPress={() => {
              setMove(false);
              setMenu(false);
            }}
            style={StyleSheet.absoluteFill}
          />
        )}
        {noteMenu}
        {deletion && (
          <ConfirmNoteDeletion note={deletion.note} recording={props.recordingNoteId === deletion.note.id}
            colors={colors} close={() => setDeletion(undefined)} confirm={confirmDelete} />
        )}
        {props.renderOverlay?.({ dark })}
        {capturePrompt(colors)}
      </SheetHost>
      </SwipeGroup>
      </RemovedRows.Provider>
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
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [s.menuItem, { opacity: pressed ? 0.5 : 1 }]}
    >
      <Icon name={icon} color={danger ? colors.danger : colors.text} size={20} />
      <Text
        style={{
          color: danger ? colors.danger : colors.text,
          fontSize: 15,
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
  noteContent: { paddingHorizontal: 21, paddingBottom: 36 },
  noteSection: { marginBottom: 30 },
  sectionLabel: {
    flexDirection: "row",
    gap: 9,
    alignItems: "center",
    minHeight: 44,
    marginBottom: 4,
  },
  noteRow: { flexDirection: "row", minHeight: 42, alignItems: "center" },
  noteLink: {
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
    minHeight: 46,
    paddingVertical: 6,
    flex: 1,
  },
  noteTitle: { fontSize: 17, lineHeight: 24, flex: 1 },
  expand: {
    width: 24,
    height: 42,
    justifyContent: "center",
    alignItems: "flex-start",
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
  profile: {
    paddingHorizontal: 28,
    paddingTop: 20,
    width: "100%",
    maxWidth: 700,
    alignSelf: "center",
  },
  pageTitle: { fontSize: 30, fontWeight: "700" },
  profileLabel: { fontSize: 13, marginTop: 30, marginBottom: 14 },
  setting: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 50,
  },
  settingName: { flexDirection: "row", gap: 14, alignItems: "center" },
  systemTheme: { minHeight: 44, justifyContent: "center", paddingLeft: 36 },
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
