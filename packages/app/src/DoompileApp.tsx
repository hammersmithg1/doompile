import { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Appearance,
  ActivityIndicator,
  Animated,
  Keyboard,
  PanResponder,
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
import { brandCopy } from "../../design/copy";
import { Icon, IconButton, haptic, webA11y } from "./Ui";
import type { DoompileAppProps, NoteSummary, SaveStatus } from "./types";

type Tab = "notes" | "daily" | "tasks" | "search" | "profile";
const tabs: {
  id: Tab;
  label: string;
  icon: "file" | "inbox" | "circle-check" | "search" | "user";
}[] = [
  { id: "search", label: "Поиск", icon: "search" },
  { id: "notes", label: "Заметки", icon: "file" },
  { id: "daily", label: "Daily Inbox", icon: "inbox" },
  { id: "tasks", label: "Задачи", icon: "circle-check" },
];
const title = (note: NoteSummary) => note.title.trim() || "Без названия";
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
}: {
  status?: SaveStatus;
  label?: string;
  colors: AppColors;
  compact?: boolean;
}) {
  const text = statusText(status, label);
  return (
    <View
      testID="save-status"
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
function Navigation({
  tab,
  onChange,
  colors,
}: {
  tab: Tab;
  onChange: (tab: Tab) => void;
  colors: AppColors;
}) {
  const [revealed, setRevealed] = useState(false);
  const [reduced, setReduced] = useState(false);
  const pull = useRef(new Animated.Value(0)).current;
  const crossed = useRef(false);
  const selected = useRef(tab);
  selected.current = tab;
  const revealRef = useRef(revealed);
  revealRef.current = revealed;
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduced);
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduced,
    );
    return () => sub.remove();
  }, []);
  const reveal = () => {
    haptic();
    setRevealed(true);
    Animated.spring(pull, {
      toValue: 56,
      useNativeDriver: false,
      tension: 75,
      friction: 11,
    }).start();
  };
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, g) =>
          Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
        onPanResponderGrant: () => {
          crossed.current = false;
        },
        onPanResponderMove: (_, g) => {
          const value = Math.max(
            0,
            Math.min(70, (revealRef.current ? 56 : 0) + g.dx * 0.55),
          );
          pull.setValue(value);
          if (value >= 48 && !crossed.current) {
            haptic();
            crossed.current = true;
          }
        },
        onPanResponderRelease: (_, g) => {
          const open = revealRef.current ? g.dx > -55 : g.dx > 87;
          setRevealed(open);
          Animated.spring(pull, {
            toValue: open ? 56 : 0,
            useNativeDriver: false,
            tension: 75,
            friction: 11,
          }).start();
        },
        onPanResponderTerminate: () => {
          Animated.spring(pull, {
            toValue: revealRef.current ? 56 : 0,
            useNativeDriver: false,
          }).start();
        },
      }),
    [pull],
  );
  useEffect(() => {
    if (reduced) pull.setValue(revealed ? 56 : 0);
  }, [reduced, revealed, pull]);
  return (
    <View
      testID="nav-bar"
      accessible={false}
      accessibilityLabel="Навигация. Потяните вправо, чтобы открыть профиль"
      accessibilityActions={[{ name: "profile", label: "Открыть профиль" }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === "profile") {
          reveal();
          onChange("profile");
        }
      }}
      {...pan.panHandlers}
      style={s.navigation}
    >
      <Animated.View
        style={{
          width: pull,
          overflow: "hidden",
          opacity: pull.interpolate({
            inputRange: [0, 40],
            outputRange: [0, 1],
            extrapolate: "clamp",
          }),
        }}
        pointerEvents={revealed ? "auto" : "none"}
        accessibilityElementsHidden={!revealed}
        {...webA11y({ hidden: !revealed })}
        importantForAccessibility={revealed ? "auto" : "no-hide-descendants"}
      >
        <Pressable
          disabled={!revealed}
          testID="nav-profile"
          accessibilityRole={Platform.OS === "web" ? "tab" : "button"}
          accessibilityLabel="Профиль"
          accessibilityState={{
            selected: tab === "profile",
            disabled: !revealed,
          }}
          {...webA11y({ selected: tab === "profile" })}
          onPress={() => onChange("profile")}
          style={[
            s.navItem,
            s.navCircle,
            {
              backgroundColor: tab === "profile" ? colors.tool : colors.surface,
            },
          ]}
        >
          <Icon name="user" color={colors.text} />
        </Pressable>
      </Animated.View>
      {tabs.map((item) => {
        const active = tab === item.id;
        return (
          <Pressable
            key={item.id}
            testID={`nav-${item.id}`}
            accessibilityRole={Platform.OS === "web" ? "tab" : "button"}
            accessibilityLabel={item.label}
            accessibilityHint={
              item.id === "search"
                ? "Удерживайте, чтобы открыть профиль"
                : undefined
            }
            accessibilityState={{ selected: active, disabled: false }}
            {...webA11y({ selected: active })}
            onLongPress={
              item.id === "search"
                ? () => {
                    reveal();
                    onChange("profile");
                  }
                : undefined
            }
            onPress={() => {
              Keyboard.dismiss();
              onChange(item.id);
            }}
            style={({ pressed }) => [
              s.navItem,
              active && item.id !== "search" && s.navSelected,
              {
                backgroundColor: active ? colors.tool : colors.surface,
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            <Icon name={item.icon} color={colors.text} size={23} />
            {active && item.id !== "search" && (
              <Text
                numberOfLines={1}
                style={[s.navLabel, { color: colors.text }]}
              >
                {item.label}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}
function Notes({
  props,
  colors,
}: {
  props: DoompileAppProps;
  colors: AppColors;
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (key: string, setter: typeof setClosed) =>
    setter((old) => {
      const value = new Set(old);
      value.has(key) ? value.delete(key) : value.add(key);
      return value;
    });
  const ordinary = props.notes.filter((n) => !n.dailyDate);
  const known = new Set(ordinary.map((n) => n.id));
  const children = (id: string | null) =>
    ordinary.filter((n) =>
      id === null ? !n.parentId || !known.has(n.parentId) : n.parentId === id,
    );
  function row(
    note: NoteSummary,
    level = 0,
    tree = false,
    trail = new Set<string>(),
  ) {
    if (trail.has(note.id)) return null;
    const nextTrail = new Set(trail).add(note.id);
    const nested = children(note.id);
    const open = !collapsed.has(note.id);
    return (
      <View key={note.id}>
        <View
          style={[
            s.noteRow,
            { paddingLeft: tree ? Math.min(level, 5) * 18 : 0 },
          ]}
        >
          {tree && nested.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${open ? "Свернуть" : "Развернуть"} ${title(note)}`}
              accessibilityState={{ expanded: open }}
              {...webA11y({ expanded: open })}
              onPress={() => toggle(note.id, setCollapsed)}
              style={s.expand}
            >
              <Icon
                name="chevron-right"
                color={colors.muted}
                size={17}
                rotate={open ? 90 : 0}
              />
            </Pressable>
          ) : tree ? (
            <View style={s.expand} />
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={title(note)}
            testID={`note-${note.id}`}
            onPress={() => props.onSelect(note.id)}
            style={({ pressed }) => [
              s.noteLink,
              { opacity: pressed ? 0.5 : 1 },
            ]}
          >
            <Icon
              name={
                nested.length
                  ? "folder"
                  : note.favorite && !tree
                    ? "pin"
                    : "file"
              }
              color={colors.muted}
              size={22}
            />
            <Text
              numberOfLines={2}
              style={[s.noteTitle, { color: colors.text }]}
            >
              {title(note)}
            </Text>
          </Pressable>
        </View>
        {tree &&
          open &&
          nested.map((child) => row(child, level + 1, true, nextTrail))}
      </View>
    );
  }
  const roots = children(null);
  const visited = new Set<string>();
  const visit = (note: NoteSummary) => {
    if (visited.has(note.id)) return;
    visited.add(note.id);
    children(note.id).forEach(visit);
  };
  roots.forEach(visit);
  for (const note of ordinary)
    if (!visited.has(note.id)) {
      roots.push(note);
      visit(note);
    }
  const sections = [
    { id: "recent", label: "Недавние", notes: ordinary.slice(0, 5) },
    {
      id: "favorites",
      label: "Избранное",
      notes: ordinary.filter((n) => n.favorite),
    },
    { id: "all", label: "Мои заметки", notes: roots },
  ];
  return (
    <View style={s.notesPage}>
      <ScrollView testID="note-list" contentContainerStyle={s.noteContent}>
        {props.loading ? (
          <Text style={{ color: colors.muted }}>Загружаем заметки…</Text>
        ) : ordinary.length === 0 ? (
          <View style={s.empty}>
            <Icon name="file" size={36} color={colors.muted} />
            <Text style={[s.emptyTitle, { color: colors.text }]}>
              Здесь будут ваши заметки
            </Text>
            <Text style={[s.emptyBody, { color: colors.muted }]}>
              Добавьте первую заметку кнопкой с карандашом.
            </Text>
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
                <Text style={{ color: colors.muted, fontSize: 15 }}>
                  {section.label}
                </Text>
                <Icon
                  name="chevron-right"
                  color={colors.muted}
                  size={16}
                  rotate={closed.has(section.id) ? 0 : 90}
                />
              </Pressable>
              {!closed.has(section.id) &&
                (section.notes.length ? (
                  section.notes.map((n) => row(n, 0, section.id === "all"))
                ) : (
                  <Text style={[s.favoritesEmpty, { color: colors.muted }]}>
                    Избранные заметки появятся здесь
                  </Text>
                ))}
            </View>
          ))
        )}
        {props.saveStatus === "offline" && (
          <Text style={[s.offline, { color: colors.muted }]}>
            Ожидает синхронизации
          </Text>
        )}
      </ScrollView>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Новая заметка"
        accessibilityState={{ disabled: Boolean(props.loading) }}
        disabled={props.loading}
        testID="create-note"
        onPress={() => props.onCreate()}
        style={({ pressed }) => [
          s.createNote,
          {
            backgroundColor: colors.tool,
            borderColor: colors.line,
            opacity: props.loading ? 0.4 : pressed ? 0.6 : 1,
          },
        ]}
      >
        <Icon name="square-pen" color={colors.text} size={28} />
      </Pressable>
    </View>
  );
}
export function DoompileApp(props: DoompileAppProps) {
  const system = useAppColorScheme();
  const [override, setOverride] = useState<boolean | null>(null);
  const dark = props.dark ?? override ?? system === "dark";
  const colors = appColors(dark);
  const changeTheme = (value: boolean | null) => {
    setOverride(value);
    if (Platform.OS !== "web")
      Appearance.setColorScheme(
        value === null ? "unspecified" : value ? "dark" : "light",
      );
    if (value !== null) props.onThemeChange?.(value);
  };
  const [tab, setTab] = useState<Tab>("daily");
  const [menu, setMenu] = useState(false);
  const [move, setMove] = useState(false);
  const [fresh, setFresh] = useState(false);
  const { width } = useWindowDimensions();
  useEffect(() => {
    setMenu(false);
    setMove(false);
  }, [props.selectedNote?.id]);
  const selected = props.selectedNote;
  const changeTab = (next: Tab) => {
    props.onSelect(null);
    setTab(next);
    setMenu(false);
    setFresh(false);
  };
  const select = (id: string | null) => {
    setFresh(false);
    props.onSelect(id);
  };
  const create = (parentId?: string) => {
    setFresh(true);
    props.onCreate(parentId);
    setMenu(false);
  };
  const pageProps = { ...props, onSelect: select, onCreate: create };
  function parents() {
    const excluded = new Set([selected!.id]);
    let before = 0;
    do {
      before = excluded.size;
      for (const note of props.notes)
        if (note.parentId && excluded.has(note.parentId)) excluded.add(note.id);
    } while (before !== excluded.size);
    return props.notes.filter((n) => !excluded.has(n.id) && !n.dailyDate);
  }
  return (
    <View
      testID="doompile-app"
      style={[s.root, { backgroundColor: colors.background }]}
    >
      {selected ? (
        props.renderHistory ? (
          props.renderHistory({ dark })
        ) : (
          <View style={s.editorPage}>
            <View
              style={[
                s.editorBar,
                { paddingHorizontal: width < 600 ? 14 : 28 },
              ]}
            >
              <IconButton
                colors={colors}
                name="arrow-left"
                label="К списку заметок"
                testID="back-to-notes"
                onPress={() => {
                  Keyboard.dismiss();
                  props.onSelect(null);
                  setTab(selected.dailyDate ? "daily" : "notes");
                  setMenu(false);
                  setFresh(false);
                }}
              />
              <View style={s.editorStatus}>
                <Status
                  colors={colors}
                  status={props.saveStatus}
                  label={props.statusLabel}
                  compact
                />
              </View>
              <IconButton
                colors={colors}
                name="more-horizontal"
                label="Действия с заметкой"
                testID="note-more"
                active={menu}
                onPress={() => {
                  Keyboard.dismiss();
                  setMenu((v) => !v);
                }}
              />
            </View>
            <View style={s.document}>
              {props.renderEditor({
                noteId: selected.id,
                dark,
                autoFocus: fresh,
              })}
            </View>
            {menu && (
              <View
                style={[
                  s.menu,
                  { backgroundColor: colors.surface, borderColor: colors.line },
                ]}
              >
                <ScrollView style={{ maxHeight: 400 }}>
                  {move ? (
                    <>
                      <MenuItem
                        colors={colors}
                        icon="arrow-left"
                        label="Назад"
                        onPress={() => setMove(false)}
                      />
                      <MenuItem
                        colors={colors}
                        icon="file"
                        label="В корень заметок"
                        onPress={() => {
                          props.onMetadata?.(selected.id, { parentId: null });
                          setMenu(false);
                        }}
                      />
                      {parents().map((n) => (
                        <MenuItem
                          key={n.id}
                          colors={colors}
                          icon="folder"
                          label={title(n)}
                          onPress={() => {
                            props.onMetadata?.(selected.id, { parentId: n.id });
                            setMenu(false);
                          }}
                        />
                      ))}
                    </>
                  ) : (
                    <>
                      <Status
                        colors={colors}
                        status={props.saveStatus}
                        label={props.statusLabel}
                      />
                      <View style={{ height: 10 }} />
                      {!selected.dailyDate && (
                        <>
                          <MenuItem
                            colors={colors}
                            icon="pin"
                            label={
                              selected.favorite
                                ? "Убрать из избранного"
                                : "В избранное"
                            }
                            testID="favorite-note"
                            onPress={() => {
                              props.onMetadata?.(selected.id, {
                                favorite: !selected.favorite,
                              });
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
                            onPress={() => setMove(true)}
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
                        label="Удалить заметку"
                        testID="delete-note"
                        danger
                        onPress={() => {
                          props.onDelete(selected.id);
                          setMenu(false);
                        }}
                      />
                    </>
                  )}
                </ScrollView>
              </View>
            )}
          </View>
        )
      ) : (
        <View style={s.page}>
          <View style={s.headerWidth}>
            <Navigation tab={tab} onChange={changeTab} colors={colors} />
          </View>
          {tab === "notes" ? (
            <Notes props={pageProps} colors={colors} />
          ) : tab === "daily" ? (
            props.renderDaily?.({ dark, onOpen: select })
          ) : tab === "profile" ? (
            <ScrollView contentContainerStyle={s.profile}>
              <Text style={[s.pageTitle, { color: colors.text }]}>Профиль</Text>
              <Text style={[s.profileLabel, { color: colors.muted }]}>
                Оформление
              </Text>
              <View style={s.setting}>
                <View style={s.settingName}>
                  <Icon name={dark ? "moon" : "sun"} color={colors.text} />
                  <Text style={{ color: colors.text, fontSize: 17 }}>
                    Тёмная тема
                  </Text>
                </View>
                <Switch
                  testID="theme-toggle"
                  accessibilityLabel="Тёмная тема"
                  value={dark}
                  onValueChange={(value) => {
                    changeTheme(value);
                  }}
                  trackColor={{ false: colors.line, true: colors.accent }}
                  thumbColor={colors.text}
                  {...(Platform.OS === "web"
                    ? { activeThumbColor: colors.text }
                    : {})}
                />
              </View>
              <Pressable
                accessibilityRole="button"
                onPress={() => changeTheme(null)}
                style={s.systemTheme}
              >
                <Text style={{ color: colors.muted, fontSize: 14 }}>
                  Как в системе
                </Text>
              </Pressable>
              <Text style={[s.profileLabel, { color: colors.muted }]}>
                Хранение заметок
              </Text>
              <Status
                status={props.saveStatus}
                label={props.statusLabel}
                colors={colors}
              />
              {props.onRetry && (
                <MenuItem
                  colors={colors}
                  icon="refresh-cw"
                  label="Синхронизировать"
                  onPress={props.onRetry}
                />
              )}
              <Text
                style={[s.profileLabel, { color: colors.muted, marginTop: 42 }]}
              >
                Doompile
              </Text>
              <Text style={{ color: colors.muted, fontSize: 13 }}>
                {brandCopy.motto}
              </Text>
            </ScrollView>
          ) : (
            <View style={s.placeholder}>
              <Icon
                name={tab === "tasks" ? "circle-check" : "search"}
                color={colors.muted}
                size={34}
              />
              <Text style={[s.emptyTitle, { color: colors.text }]}>
                {tab === "tasks" ? "Задачи" : "Поиск"}
              </Text>
              <Text style={[s.emptyBody, { color: colors.muted }]}>
                {tab === "tasks"
                  ? "Список задач появится здесь позже."
                  : "Поиск по заметкам появится здесь позже."}
              </Text>
            </View>
          )}
        </View>
      )}
      {props.error && (
        <View
          accessibilityRole="alert"
          style={[
            s.banner,
            { backgroundColor: colors.urgent, borderColor: colors.danger },
          ]}
        >
          <Text style={{ color: colors.text, flex: 1, fontSize: 13 }}>
            {props.error}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={props.onRetry}
            style={s.bannerAction}
          >
            <Text style={{ color: colors.danger }}>Повторить</Text>
          </Pressable>
        </View>
      )}
      {props.canUndo && (
        <View
          style={[
            s.banner,
            { backgroundColor: colors.text, borderColor: colors.text },
          ]}
        >
          <Text style={{ color: colors.background, flex: 1 }}>
            Заметка удалена
          </Text>
          <Pressable
            testID="undo-delete"
            accessibilityRole="button"
            accessibilityLabel="Отменить удаление"
            onPress={props.onUndo}
            style={s.bannerAction}
          >
            <Text style={{ color: colors.background, fontWeight: "600" }}>
              Отменить
            </Text>
          </Pressable>
        </View>
      )}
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
      <Icon
        name={icon}
        color={danger ? colors.danger : colors.text}
        size={20}
      />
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
  headerWidth: { width: "100%", maxWidth: 800, alignSelf: "center" },
  navigation: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 17,
    gap: 10,
  },
  navItem: {
    height: 48,
    width: 48,
    minWidth: 48,
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 48,
    paddingHorizontal: 0,
    borderRadius: 26,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    overflow: "hidden",
  },
  navCircle: { marginRight: 0 },
  navSelected: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    width: 0,
    paddingHorizontal: 14,
    justifyContent: "flex-start",
  },
  navLabel: { fontSize: 16, fontWeight: "600", flexShrink: 1 },
  notesPage: {
    flex: 1,
    minHeight: 0,
    width: "100%",
    maxWidth: 800,
    alignSelf: "center",
  },
  noteContent: { paddingHorizontal: 24, paddingTop: 7, paddingBottom: 110 },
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
    minHeight: 42,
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
  createNote: {
    position: "absolute",
    right: 22,
    bottom: 22,
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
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
  placeholder: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 17,
    paddingHorizontal: 24,
    paddingBottom: 70,
  },
  offline: { fontSize: 13, paddingVertical: 14 },
  editorPage: { flex: 1, minHeight: 0 },
  editorBar: { height: 64, flexDirection: "row", alignItems: "center", gap: 8 },
  editorStatus: { marginLeft: "auto", marginRight: 6 },
  status: { flexDirection: "row", alignItems: "center", gap: 7, flexShrink: 1 },
  document: { flex: 1, minHeight: 0 },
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
  banner: {
    position: "absolute",
    bottom: 85,
    left: 18,
    right: 18,
    maxWidth: 680,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 15,
    paddingLeft: 15,
    paddingRight: 7,
    minHeight: 54,
    gap: 8,
  },
  bannerAction: {
    minHeight: 44,
    paddingHorizontal: 10,
    justifyContent: "center",
  },
});
export type {
  DoompileAppProps,
  EditorRenderProps,
  NoteSummary,
  SaveStatus,
} from "./types";
