import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Keyboard, StyleSheet, Text, View, useWindowDimensions, ScrollView } from "react-native";
import { addDays, dailyNoteDate, localDateKey } from "./daily";
import { useSearchCursor } from "./SearchCursor";
import { SwipeScrollView } from "./SwipeActions";
import { TaskActions, taskCheckInset } from "./PlanActions";
import { CollapsingRows } from "./CollapsingRows";
import { deadline, Segment, TaskCheck, TaskSheet } from "./TaskProperties";
import { Action, Choice, controls, Field, Sheet } from "./Controls";
import { Pressable, CreateButton, haptic, Icon, IconButton, useDesktop, useListAction, webA11y } from "./Ui";
import { desktopCanvas, type AppColors } from "./theme";
import {
  dayLabel,
  taskSearchHit,
  scopes,
  searchNotes,
  taskOrder,
  taskFolders,
  taskParents,
  sourceLabel,
  termsFor,
  type IndexedNote,
  type OpenSource,
  type Scope,
  type Task,
  type TaskPatch,
} from "./library";
import type { NotesRepository } from "./repository";
import { NoteActions, type NoteCommands } from "./NoteActions";
import { eventForNote } from "./agenda";
import { TaskBoard } from "./TaskBoard";
import { DirectoryAccess, useContactHits } from "./ContactViews";
import { assignedField, personAliases } from "./person-model";
import { taskStates, type TaskStatus } from "./task-pages";

function More({ colors, onPress }: { colors: AppColors; onPress: () => void }) {
  return <Action colors={colors} label="Показать ещё" onPress={onPress} icon="plus" />;
}

export function SearchResults({
  rows,
  repository,
  tasks,
  today,
  query,
  colors,
  onOpen,
  browse = false,
  trash,
  commands,
  onCreate,
}: {
  rows: IndexedNote[];
  repository: NotesRepository;
  today: string;
  tasks: Task[];
  query: string;
  colors: AppColors;
  onOpen: OpenSource;
  browse?: boolean;
  commands?: NoteCommands;
  trash?: React.ReactNode;
  onCreate?: () => void;
}) {
  const [scope, setScope] = useState<Scope>(browse ? "notes" : "all");
  const [limit, setLimit] = useState(40);
  const desktop = useDesktop();
  const delayed = useDeferredValue(query);
  const deferred = desktop ? query : delayed;
  const actions = useTaskActions(repository, onOpen);
  const contacts = useContactHits(scope === "people" ? deferred.trim() : "");
  const items = useMemo(
    () => (scope === "tasks" ? [] : searchNotes(rows, deferred, scope, contacts)),
    [rows, deferred, scope, contacts],
  );
  const matchingTasks = useMemo(() => {
    if (scope !== "tasks") return [];
    const terms = termsFor(deferred);
    if (!terms.length) return [...tasks].sort(taskOrder);
    const notes = rows.map((row) => row.note);
    const folders = taskFolders(notes);
    const pages = new Map(notes.map((n) => [n.id, n]));
    return tasks
      .flatMap(
        (task) =>
          taskSearchHit(
            task,
            terms,
            folders.get(task.noteId)?.label,
            task.pageId ? pages.get(task.pageId) : undefined,
            pages,
          ) ?? [],
      )
      .sort(taskOrder);
  }, [scope, tasks, deferred, rows]);
  const total = items.length + matchingTasks.length;
  // A recent row can already be the requested hit while the mobile list
  // is catching up. Navigate with the live query, even on an immediate tap.
  const openResult = useListAction((id: string) => onOpen(id, { query }));
  // Reset position on input, not on the later mobile results render. If
  // recent rows already match, the user can be scrolling them by then.
  const cursor = useSearchCursor(query, scope, Math.min(total, limit), index => {
    if (scope === "tasks") actions.open(matchingTasks[index]);
    else openResult(items[index].note.id);
  });
  useEffect(() => {
    setLimit(40);
  }, [scope, deferred]);
  const keys = (Object.keys(scopes) as Scope[]).filter((key) =>
    browse ? !["all", "days"].includes(key) : true,
  );
  const choices = keys.map(key => (
    <Choice key={key} colors={colors} testID={"scope-" + key} selected={scope === key}
      label={scopes[key]} onPress={() => setScope(key)} />
  ));
  return (
    <View style={[controls.page, desktop && { maxWidth: 1050, paddingHorizontal: 7 }]}>
      <View style={[controls.row, { paddingHorizontal: 21, paddingTop: desktop ? 24 : 4, paddingBottom: desktop ? 16 : 8 }]}>
        <Text accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={.8}
          style={[controls.pageTitle, { color: colors.text, flexShrink: 1 }, !desktop && { fontSize: 22 }]}>
          {browse || scope === "people" ? scopes[scope] : query.trim() ? "Результаты" : "Недавние"}
        </Text>
        <Text accessibilityLiveRegion="polite" style={{ color: colors.muted, fontSize: 15 }}>{total}</Text>
        {browse && onCreate && scope !== "tasks" && scope !== "people" && (
          <View style={[controls.row, { marginLeft: "auto" }]}>
            {trash}
            <CreateButton colors={colors} label="Заметка" accessibleLabel="Создать заметку"
              testID="library-new-note" onPress={onCreate} />
          </View>
        )}
      </View>
      <SwipeScrollView
        ref={cursor.scroll} scrollEventThrottle={32}
        onScroll={desktop && !browse ? event => { cursor.y.current = event.nativeEvent.contentOffset.y; } : undefined}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        directionalLockEnabled
        testID={browse ? "notes-overview" : "search-results"}
        contentContainerStyle={styles.content}
      >
        {desktop ? <View style={[controls.wrap, { marginBottom: 16 }]}>{choices}</View> : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
            style={{ marginHorizontal: -21, marginBottom: 8, flexGrow: 0 }}
            contentContainerStyle={{ paddingHorizontal: 21, alignItems: "center", gap: 7 }}>
            {choices}
          </ScrollView>
        )}
        {scope === "people" && !query.trim() && <DirectoryAccess colors={colors} />}
        {!total && (
          <View style={styles.empty}>
            <Icon name={query.trim() ? "search" : scope === "people" ? "users" : "file"} color={colors.muted} size={29} />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>
              {query.trim() ? "Ничего не найдено" : "Здесь пока пусто"}
            </Text>
            <Text style={[styles.emptyBody, { color: colors.muted }]}>
              {query.trim()
                ? "Попробуй другое слово или убери фильтр."
                : scope === "people"
                  ? "Открой «Люди» в настройках, чтобы добавить человека."
                : scope === "tasks"
                  ? "Добавь задачу в разделе задач или чекбокс в любой заметке."
                  : scope === "favorites"
                    ? desktop ? "Закрепи заметку через контекстное меню или кнопкой в редакторе." : "Смахни заметку вправо или нажми на булавку в редакторе."
                    : "Сохрани первую мысль в инбоксе или создай заметку."}
            </Text>
          </View>
        )}
        <CollapsingRows>{items.slice(0, limit).map((item, index) => {
          const { note, title, types } = item;
          const excerpt = scope === "people"
            ? [contacts.get(note.id)?.hint, ...personAliases(note), item.excerpt].filter(Boolean).join(" · ")
            : item.excerpt;
          const day = dailyNoteDate(note);
          const plan = eventForNote(note);
          const icon = types.has("people") ? "user" : day
            ? "inbox"
            : types.has("tasks")
              ? "circle-check"
              : types.has("meetings")
                ? "calendar"
                : types.has("photos")
                  ? "image"
                  : types.has("voice")
                    ? "mic"
                    : "file";
          const open = () => openResult(note.id);
          const stamp = day ? "Заметка дня" : plan ? dayLabel(plan.date) + " · " + plan.time
            : dayLabel(localDateKey(new Date(note.updatedAt)));
          const render = (control: React.ComponentProps<typeof Pressable>) => (
            <Pressable
              key={note.id}
              testID={"result-" + note.id}
              accessibilityRole="button"
              accessibilityLabel={title}
              {...control}
              style={({ pressed }) => [
                styles.result,
                desktop && { paddingHorizontal: 10, paddingVertical: 11, minHeight: 52, gap: 11 },
                { borderColor: colors.line, backgroundColor: pressed ? colors.tool : "transparent" },
              ]}
            >
              <Icon name={icon} color={colors.muted} size={desktop ? 18 : 20} />
              <View style={{ flex: 1, minWidth: 0, gap: desktop ? 2 : 5 }}>
                <View style={controls.row}>
                  <Text numberOfLines={desktop ? 1 : 2} style={[styles.resultTitle, desktop && { fontSize: 15 }, { color: colors.text }]}>
                    {title}
                  </Text>
                  {types.has("favorites") && <Icon name="pin" color={colors.accent} size={17} />}
                </View>
                {Boolean(excerpt) && (
                  <Text numberOfLines={desktop ? 1 : 2} style={{ color: colors.muted, fontSize: desktop ? 14 : 15, lineHeight: 20 }}>
                    {excerpt}
                  </Text>
                )}
                {!desktop && scope !== "people" && <Text style={{ color: colors.muted, fontSize: 12 }}>{stamp}</Text>}
              </View>
              {desktop && scope !== "people" && <Text style={{ color: colors.muted, fontSize: 13 }}>{stamp}</Text>}
              {!commands && <Icon name="chevron-right" color={colors.muted} size={16} />}
            </Pressable>
          );
          return cursor.row(index, commands ? (
            <NoteActions
              key={note.id}
              colors={colors}
              open={open}
              commands={commands}
              note={{ ...note, task: types.has("tasks"), dailyDate: day, favorite: types.has("favorites") }}
            >
              {render}
            </NoteActions>
          ) : (
            render({ onPress: open })
          ), colors.tool);
        })}</CollapsingRows>
        {scope === "tasks" && Boolean(actions.notice) && (
          <Text accessibilityRole="alert" style={{ color: colors.danger }}>
            {actions.notice}
          </Text>
        )}
        {matchingTasks.slice(0, limit).map((task, index) => cursor.row(index,
          <TaskRow
            key={task.key}
            task={task}
            today={today}
            colors={colors}
            onOpen={onOpen}
            fullDate
            actions={actions}
          />, colors.tool
        ))}
        {total > limit && <More colors={colors} onPress={() => setLimit((n) => n + 60)} />}
      </SwipeScrollView>
      {scope === "tasks" && actions.editing && (
        <TaskSheet
          colors={colors}
          repository={repository}
          task={actions.editing}
          close={() => {
            Keyboard.dismiss();
            actions.setEditing(null);
          }}
          onOpen={onOpen}
          onSaved={() => actions.setNotice("")}
        />
      )}
    </View>
  );
}

const taskScopes = { all: "Все", open: "Открытые", done: "Готово" };
const standalone = { id: "standalone", label: "Самостоятельные" };
const timeScopes = {
  any: "Любой срок",
  now: "Сегодня и просроченные",
  overdue: "Просроченные",
  upcoming: "Предстоящие",
  unscheduled: "Без срока",
};
function matchesTime(scope: TimeFilter, date: string | null, done: boolean, today: string) {
  switch (scope) {
    case "now": return date === today || (!done && !!date && date < today);
    case "overdue": return !done && !!date && date < today;
    case "upcoming": return !!date && date > today;
    case "unscheduled": return !date;
    case "any": return true;
  }
}
type Filter = keyof typeof taskScopes;
type TimeFilter = keyof typeof timeScopes;
export function taskGroup(task: Task, today: string) {
  if (task.checked) return "Выполнены";
  if (task.date && task.date < today) return "Просрочены";
  if (task.pinned) return "Закреплённые";
  if (!task.date) return "Без срока";
  if (task.date === today) return "Сегодня";
  return task.date === addDays(today, 1) ? "Завтра" : dayLabel(task.date);
}

function useTaskActions(repository: NotesRepository, onOpen: OpenSource) {
  const [editing, setEditing] = useState<Task | null>(null);
  const [notice, setNotice] = useState("");
  const update = (task: Task, patch: TaskPatch) => {
    setNotice(repository.patchTask(task, patch) ? "" : "Задача изменилась. Выбери её ещё раз.");
  };
  const open = (task: Task) => {
    const id = repository.openTask(task);
    if (id) onOpen(id);
    else setNotice("Не удалось открыть задачу. Проверь исходную заметку.");
  };

  return { editing, setEditing, notice, setNotice, update, open };
}

function TaskRow({
  task,
  today,
  colors,
  onOpen,
  fullDate,
  actions,
}: {
  task: Task;
  today: string;
  colors: AppColors;
  onOpen: OpenSource;
  fullDate: boolean;
  actions: ReturnType<typeof useTaskActions>;
}) {
  const { update, open, setEditing } = actions;
  const desktop = useDesktop();
  const late = !!task.date && task.date < today && !task.checked;
  const showDate = !!task.date && (desktop || fullDate || late || task.checked || task.pinned);
  const origin = (canTap: () => boolean) => task.path || task.parentId ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={"Открыть источник " + task.source}
      onPress={() => {
        if (!canTap()) return;
        if (task.parentId) onOpen(task.parentId);
        else onOpen(task.noteId, { task });
      }}
      style={({ pressed }) => [styles.origin, desktop && { minHeight: 34 }, pressed && { opacity: .6 }]}
    >
      <Icon name="arrow-up-right" size={14} color={colors.muted} />
      <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 13, flexShrink: 1 }}>
        {task.source}
      </Text>
    </Pressable>
  ) : task.source ? (
    <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 13 }}>{task.source}</Text>
  ) : null;
  const toggle = () => update(task, { checked: !task.checked });
  return (
    <TaskActions
      task={task}
      colors={colors}
      open={() => open(task)}
      edit={() => setEditing(task)}
      update={patch => update(task, patch)}
    >
      {(control, canTap) => (
        <View
          testID={"task-" + task.key}
          style={[styles.task, !desktop && { backgroundColor: colors.background }]}
        >
          <TaskCheck colors={colors} task={task} onPress={() => { if (canTap()) toggle(); }} />
          <View style={{ flex: 1, minWidth: 0, paddingVertical: 5 }}>
            <Pressable
              {...control}
              accessibilityRole="button"
              accessibilityLabel={"Открыть задачу " + task.text}
              testID={"open-task-" + task.key}
              style={({ pressed }) => [
                {
                  minHeight: desktop ? 36 : task.source ? 31 : 44,
                  justifyContent: "center",
                  opacity: pressed ? 0.55 : 1,
                },
              ]}
            >
              <Text
                numberOfLines={3}
                style={{
                  color: task.checked ? colors.muted : colors.text,
                  textDecorationLine: task.checked ? "line-through" : "none",
                  fontSize: desktop ? 15 : 16,
                  lineHeight: desktop ? 20 : 22,
                }}
              >
                {task.text}
              </Text>
              {!!task.relation && (
                <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 13, lineHeight: 19 }}>
                  {task.relation}
                </Text>
              )}
              {!!task.excerpt && (
                <Text
                  numberOfLines={desktop ? 1 : 2}
                  style={{ color: colors.muted, fontSize: 14, lineHeight: 19, marginVertical: 3 }}
                >
                  {task.excerpt}
                </Text>
              )}
            </Pressable>
            {!desktop && origin(canTap)}
          </View>
          {desktop && <View style={{ width: "23%", maxWidth: 216, minWidth: 0 }}>{origin(canTap)}</View>}
          {task.pinned && <Icon name="pin" color={colors.accent} size={16} />}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={"Настроить задачу " + task.text + ", " + taskStates[task.status] + ", " + deadline(task.date, today)}
            onPress={() => { if (canTap()) setEditing(task); }}
            testID={"edit-task-" + task.key}
            style={({ pressed }) => [
              styles.properties,
              desktop && { minWidth: 96, minHeight: 38, gap: 2, borderRadius: 7 },
              { backgroundColor: pressed ? colors.tool : "transparent" },
            ]}
          >
            {task.status === "doing" && (
              <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>В работе</Text>
            )}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Icon name="calendar" size={15} color={late ? colors.danger : colors.muted} />
              {(showDate || desktop) && (
                <Text style={{ color: late ? colors.danger : colors.muted, fontSize: 13 }}>
                  {deadline(task.date, today)}
                </Text>
              )}
            </View>
          </Pressable>
          <View pointerEvents="none" style={[styles.taskDivider, { backgroundColor: colors.line }]} />
        </View>
      )}
    </TaskActions>
  );
}

// Only navigation state survives a detour into a document. Drafts and
// dialogs retain their own lifecycle. Workspace scopes this to one account.
export type TaskPanelMemory = {
  filters?: {
    filter: Filter; scope: TimeFilter; query: string; byNote: boolean; folderId: string; personId: string;
    collapsed: Set<string>; mode: "list" | "board";
  };
  scrollY?: number;
  column?: TaskStatus;
};

export function TaskPanel({
  memory,
  tasks,
  repository,
  colors,
  onOpen,
  today,
  active,
  openDue,
  clearOpenDue,
}: {
  memory: TaskPanelMemory;
  openDue: boolean;
  clearOpenDue: () => void;
  tasks: Task[];
  repository: NotesRepository;
  colors: AppColors;
  onOpen: OpenSource;
  today: string;
  active: boolean;
}) {
  const viewport = useWindowDimensions();
  const desktop = useDesktop();
  const [panelWidth, setPanelWidth] = useState(0);
  const filterButton = useRef<View>(null);
  const groupingButton = useRef<View>(null);
  const [anchor, setAnchor] = useState(filterButton);
  const firstView = useRef(memory.filters).current;
  const restoredQuery = useRef(!!firstView?.query);
  const scroll = useRef<ScrollView>(null);
  const restoreY = useRef(openDue ? 0 : memory.scrollY ?? 0);
  const compact = viewport.width < 400 * Math.max(viewport.fontScale, 1);
  const [filter, setFilter] = useState<Filter>(firstView?.filter ?? "all");
  const [scope, setScope] = useState<TimeFilter>(firstView?.scope ?? "any");
  const [filters, setFilters] = useState(false);
  const [search, setSearch] = useState(!!firstView?.query);
  const [query, setQuery] = useState(firstView?.query ?? "");
  const [limit, setLimit] = useState(60);
  const actions = useTaskActions(repository, onOpen);
  const { editing, setEditing, notice, setNotice } = actions;
  const [adding, setAdding] = useState<TaskStatus | null>(null);
  const [mode, setMode] = useState<"board" | "list">(firstView?.mode ?? "list");
  const [showColumn, setShowColumn] = useState<{ status: TaskStatus } | undefined>(memory.column ? { status: memory.column } : undefined);
  const [folderId, setFolderId] = useState(firstView?.folderId ?? "");
  const [personId, setPersonId] = useState(firstView?.personId ?? "");
  const [pick, setPick] = useState<"folder" | "person">();
  const preference = "doompile:prefs:tasks:" + repository.key;
  const picked = useRef(!!firstView);
  useEffect(() => {
    let alive = true;
    void repository.storage.getItem(preference).then(value => {
      if (alive && !picked.current && (value === "board" || value === "list")) setMode(value);
    }).catch(() => {});
    return () => { alive = false; };
  }, [repository, preference]);
  const switchView = (value: "board" | "list") => {
    if (mode === value) return;
    haptic();
    picked.current = true;
    setShowColumn(undefined);
    setMode(value);
    void repository.storage.setItem(preference, value).catch(() => {});
  };
  const board = mode === "board";
  const add = (status: TaskStatus) => { setNotice(""); setAdding(status); };

  const [byNote, setByNote] = useState(firstView?.byNote ?? false);
  const [collapsed, setCollapsed] = useState(() => firstView?.collapsed ?? new Set<string>());
  useLayoutEffect(() => {
    memory.filters = { filter, scope, query, byNote, folderId, personId, collapsed, mode };
  }, [memory, filter, scope, query, byNote, folderId, personId, collapsed, mode]);
  const deferred = useDeferredValue(query);
  const notes = repository.getSnapshot().notes;
  const folders = useMemo(() => taskFolders(notes), [notes]);
  const notesById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const ordered = useMemo(() => [...tasks].sort(taskOrder), [tasks]);
  const list = useMemo(() => {
    const terms = termsFor(deferred);
    const groups = new Map<string, { label: string; tasks: Task[] }>();
    const counts = { all: 0, open: 0, done: 0 };
    const columns: Task[] = [];
    const projects = new Map<string, string>();
    const people = new Map<string, string>();
    for (const task of ordered) {
      const folder =
        !task.path && !notesById.get(task.noteId)?.content.attrs?.parentId
          ? standalone
          : folders.get(task.noteId) ?? standalone;
      projects.set(folder.id, folder.label);
      const parents = taskParents(task, notesById);
      for (const note of parents) projects.set(note.id, sourceLabel(note));
      const field = task.pageId ? assignedField(notesById.get(task.pageId)) : null;
      const assignee = field?.kind === "note" ? field.value : null;
      if (assignee && notesById.has(assignee)) people.set(assignee, notesById.get(assignee)!.title || "Без имени");
      if (folderId && folderId !== folder.id && !parents.some(note => note.id === folderId)) continue;
      if (personId && (personId === "none" ? !!assignee : personId !== assignee)) continue;
      const hit = taskSearchHit(
        task,
        terms,
        folder?.label,
        task.pageId ? notesById.get(task.pageId) : undefined,
        notesById,
      );
      if (!hit) continue;
      if (!matchesTime(scope, task.date, task.checked, today)) continue;
      counts.all++;
      counts[task.checked ? "done" : "open"]++;
      if ((filter === "open" && task.checked) || (filter === "done" && !task.checked)) continue;
      const owner = !task.path ? parents[0] : undefined;
      const row = owner && !hit.source ? { ...hit, source: sourceLabel(owner), parentId: owner.id } : hit;
      const label = byNote ? folder.label : taskGroup(task, today);
      const key = byNote ? folder.id : label;
      const group = groups.get(key) ?? { label, tasks: [] };
      group.tasks.push(row);
      groups.set(key, group);
      columns.push(row);
    }
    return { groups, counts, total: columns.length, columns, projects, people };
  }, [ordered, folders, filter, byNote, deferred, today, scope, notesById, personId, folderId]);
  const { counts, total } = list;
  const visible = [];
  let remaining = limit;
  let more = false;
  for (const [key, group] of list.groups) {
    if (!remaining) {
      more = true;
      break;
    }
    const folded = collapsed.has(key) && !deferred.trim();
    const items = folded ? [] : group.tasks.slice(0, remaining);
    if (!folded && items.length < group.tasks.length) more = true;
    visible.push({ key, label: group.label, count: group.tasks.length, items, folded });
    remaining -= Math.max(1, items.length);
  }
  useEffect(() => setLimit(60), [filter, query, byNote, scope, personId, folderId]);
  useEffect(() => {
    if (openDue && active) {
      setQuery("");
      setByNote(false);
      setFilter("open");
      setScope("overdue");
      setPersonId("");
      setFolderId("");
      setSearch(false);
      setCollapsed(new Set());
      clearOpenDue();
    }
  }, [openDue, active, clearOpenDue]);
  const close = () => {
    Keyboard.dismiss();
    setEditing(null);
    setAdding(null);
  };
  const reset = () => {
    setQuery("");
    setSearch(false);
    setScope("any");
    setPersonId("");
    setFolderId("");
    setFilter("all");
    setCollapsed(new Set());
  };
  const hasFilters = scope !== "any" || !!folderId || !!personId || filter !== "all";
  const closeFilters = () => { setFilters(false); setPick(undefined); };
  const currentPerson = personId === "none" ? "Без исполнителя" : list.people.get(personId) ?? "Исполнитель";
  const currentFolder = list.projects.get(folderId) ?? "Заметка";
  const statuses = (
    <View style={[controls.row, { minHeight: desktop ? 34 : 44, maxWidth: desktop ? 346 : 470 },
      desktop && !board && { flex: 1 }]} testID="tasks-count">
      <Segment colors={colors} prefix="tasks" value={filter}
        options={(Object.keys(taskScopes) as Filter[]).map(key => ({
          key, label: taskScopes[key], count: counts[key],
        }))}
        onChange={key => {
          setFilter(key);
          setCollapsed(new Set());
          if (filters) closeFilters();
        }} />
    </View>
  );
  const filtered = filters || hasFilters || (!board && byNote);
  const openFilters = (button: typeof filterButton) => {
    Keyboard.dismiss();
    setAnchor(button);
    setFilters(true);
  };
  const views = (
    <View testID="tasks-views"
      style={[controls.row, { borderRadius: desktop ? 9 : 12, backgroundColor: colors.tool, gap: 1, padding: 3 }]}>
      {(["board", "list"] as const).map(value => {
        const selected = mode === value;
        const label = value === "list" ? "Список" : "Доска";
        const color = selected ? colors.text : colors.muted;
        return (
          <Pressable key={value} accessibilityRole="button" accessibilityLabel={label}
            accessibilityState={{ selected }} {...webA11y({ pressed: selected })}
            testID={"tasks-view-" + value} onPress={() => switchView(value)}
            style={({ pressed }) => [controls.row, {
              minHeight: desktop ? 28 : 38, gap: 5, paddingHorizontal: desktop ? 11 : compact ? 9 : 10,
              borderRadius: desktop ? 6 : 9, backgroundColor: selected ? colors.surface : "transparent",
              opacity: pressed ? .6 : 1,
            }]}>
            {(desktop || !compact) && <Icon name={value === "list" ? "list" : "kanban"} size={16} color={color} />}
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={.85}
              style={{ fontWeight: selected ? "600" : "500", fontSize: desktop ? 13 : 14, color }}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
  const queryField = (
    <Field
      colors={colors} autoFocus={!restoredQuery.current}
      accessibilityLabel="Найти задачу"
      value={query} onChangeText={setQuery}
      placeholder="Задача или источник"
      autoCorrect={false} testID="task-query"
      onKeyPress={event => {
        if (event.nativeEvent.key === "Escape") { setSearch(false); setQuery(""); }
      }}
    />
  );
  const inlineQuery = desktop && panelWidth >= 668;
  return (
    <View style={[controls.page, { maxWidth: 1280 }]} onLayout={e => setPanelWidth(e.nativeEvent.layout.width)}>
      {desktop && (
        <View style={[controls.row, { paddingHorizontal: 28, paddingTop: 23, paddingBottom: 16, gap: 10 }]}>
          <Text accessibilityRole="header" style={[controls.pageTitle, { color: colors.text }]}>Задачи</Text>
          <Text style={{ color: colors.muted, fontSize: 16 }}>{total}</Text>
          <View style={{ flex: 1 }} />
          <CreateButton label="Задача" accessibleLabel="Новая задача" testID="new-task" colors={colors}
            disabled={!repository.getSnapshot().ready} onPress={() => add("todo")} />
        </View>
      )}
      <View style={[controls.row, { gap: desktop ? 9 : compact ? 2 : 5, paddingHorizontal: desktop ? 28 : compact ? 12 : 17,
        paddingTop: desktop ? 2 : 8, paddingBottom: desktop ? 14 : 9 }]}>
        {views}
        <View style={{ flex: 1 }} />
        {search && inlineQuery && <View style={{ width: Math.min(290, panelWidth - 428) }}>{queryField}</View>}
        <IconButton
          name={search ? "x" : "search"} label={search ? "Закрыть поиск по задачам" : "Поиск по задачам"}
          testID="search-tasks" colors={colors} compact={desktop} size={desktop ? 18 : 21}
          onPress={() => { restoredQuery.current = false; setSearch(!search); setQuery(""); }}
        />
        {desktop ? (
          <Pressable ref={filterButton} testID="task-filters" accessibilityRole="button" accessibilityLabel="Фильтры и группировка"
            accessibilityState={{ expanded: filters }} {...webA11y({ expanded: filters })}
            onPress={() => openFilters(filterButton)}
            style={({ pressed }) => [controls.row, { borderRadius: 8, paddingHorizontal: 10, gap: 6, minHeight: 34,
              backgroundColor: filtered ? colors.limeSoft : pressed ? colors.tool : "transparent",
              borderColor: filtered ? colors.limeSoft : colors.line, borderWidth: 1 }]}>
            <Icon name="list-filter" size={16} color={colors.text} />
            <Text style={{ fontSize: 14, color: colors.text }}>Фильтры</Text>
          </Pressable>
        ) : (
          <>
            <IconButton name="list-filter" label="Фильтры и группировка" testID="task-filters"
              colors={colors} active={filtered} onPress={() => openFilters(filterButton)} />
            <IconButton name="plus" label="Новая задача" testID="new-task" colors={colors}
              disabled={!repository.getSnapshot().ready} onPress={() => add("todo")}
              style={{ backgroundColor: colors.lime }} iconColor={colors.onLime} />
          </>
        )}
      </View>
      <View style={{ paddingHorizontal: desktop ? 28 : 16, gap: 6, paddingBottom: 5 }}>
        {search && !inlineQuery && <View style={{ marginBottom: 6 }}>{queryField}</View>}
        {!board && <View style={[desktop && { flexDirection: "row", alignItems: "center", gap: 10 }]}>
          {statuses}
          {byNote && <Pressable ref={groupingButton} accessibilityRole="button" testID="grouping-summary"
            accessibilityLabel="Группировка по заметке" onPress={() => openFilters(groupingButton)}
            style={[controls.row, { minHeight: desktop ? 34 : 44, flexShrink: 1, gap: 4 }]}>
            <Icon name="folder" size={16} color={colors.muted} />
            <Text numberOfLines={1} style={{ fontSize: 13, flexShrink: 1, color: colors.muted }}>По заметке</Text>
          </Pressable>}
        </View>}
        {(scope !== "any" || folderId || personId || (board && filter !== "all")) ? (
          <View style={controls.wrap}>
            {scope !== "any" && <Choice colors={colors} label={timeScopes[scope]} icon="x" selected
              testID="clear-task-date" onPress={() => setScope("any")} />}
            {!!folderId && <Choice colors={colors} label={currentFolder} icon="x" selected
              testID="clear-task-folder" onPress={() => setFolderId("")} />}
            {!!personId && <Choice colors={colors} label={currentPerson} icon="x" selected
              testID="clear-task-person" onPress={() => setPersonId("")} />}
            {board && filter !== "all" && <Choice colors={colors} label={taskScopes[filter]} icon="x" selected
              testID="clear-task-status" onPress={() => setFilter("all")} />}
          </View>
        ) : null}
        {Boolean(notice) && (
          <Text accessibilityRole="alert" style={{ color: colors.danger }}>
            {notice}
          </Text>
        )}
      </View>
      {board && (total > 0 || (!hasFilters && !query.trim())) ? (
        <TaskBoard tasks={list.columns} remember={status => { memory.column = status; }} colors={colors} today={today} add={add} showColumn={showColumn}
          edit={setEditing} open={actions.open} update={actions.update} />
      ) : (
      <SwipeScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        directionalLockEnabled
        testID="tasks-list"
        ref={scroll}
        scrollEventThrottle={64}
        onContentSizeChange={(_, height) => {
          if (restoreY.current > 0 && height > 0) {
            scroll.current?.scrollTo({ y: restoreY.current, animated: false });
            restoreY.current = 0;
          }
        }}
        onScroll={e => { memory.scrollY = Math.max(0, e.nativeEvent.contentOffset.y); }}
        contentContainerStyle={[styles.content, desktop && { paddingHorizontal: 28 }]}
      >
        {visible.map(({ key, label, count, items, folded }) => (
          <View key={key}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={(folded ? "Развернуть " : "Свернуть ") + label}
              accessibilityState={{ expanded: !folded }}
              {...webA11y({ expanded: !folded })}
              disabled={Boolean(deferred.trim())}
              testID={"task-group-" + key}
              style={[controls.row, { minHeight: 42, marginTop: 8 }]}
              onPress={() =>
                setCollapsed((old) => {
                  const next = new Set(old);
                  if (folded) next.delete(key);
                  else next.add(key);
                  return next;
                })
              }
            >
              {!deferred.trim() && (
                <Icon name="chevron-right" rotate={folded ? 0 : 90} size={15} color={colors.muted} />
              )}
              <Text
                numberOfLines={1}
                style={{
                  flexShrink: 1,
                  fontSize: 14,
                  fontWeight: "600",
                  color: !byNote && label === "Просрочены" ? colors.danger : colors.muted,
                }}
              >
                {label}
              </Text>
              <Text style={{ fontSize: 14, color: colors.muted }}>{count}</Text>
            </Pressable>
            {items.map((task) => (
              <TaskRow
                key={task.key}
                task={task}
                today={today}
                colors={colors}
                onOpen={onOpen}
                fullDate={byNote}
                actions={actions}
              />
            ))}
          </View>
        ))}
        {!total && (
          <View style={styles.empty}>
            <Icon name="circle-check" color={colors.accent} size={34} />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>
              {query.trim() ? "Нет совпадений" : tasks.length ? "Задач в этом списке нет" : "Пока нет задач"}
            </Text>
            <Text style={[styles.emptyBody, { color: colors.muted }]}>
              {query.trim()
                ? "Попробуй другое слово."
                : tasks.length
                  ? "Измени статус или срок в фильтре."
                  : "Создай задачу здесь или добавь чек-лист в любой заметке."}
            </Text>
            {!!tasks.length && <Choice colors={colors} label="Показать все задачи" onPress={reset} />}
          </View>
        )}
        {more && <More colors={colors} onPress={() => setLimit((n) => n + 60)} />}
      </SwipeScrollView>
      )}
      {active && filters && pick && (
        <TaskFacet colors={colors} title={pick === "folder" ? "Заметка" : "Исполнитель"}
          kind={pick} options={pick === "folder" ? list.projects : list.people} close={closeFilters}
          onSelect={value => {
            if (pick === "folder") setFolderId(value);
            else setPersonId(value);
            setCollapsed(new Set());
            closeFilters();
          }} />
      )}
      {active && filters && !pick && (
        <Sheet colors={colors} title={board ? "Фильтры" : "Настройки списка"} anchor={desktop ? anchor : undefined} close={closeFilters}>
          {board ? statuses : (
            <>
              <Text style={[controls.caption, { color: colors.muted }]}>Группировка</Text>
              <View style={[controls.row, { minHeight: 44 }]}>
                <Segment colors={colors} prefix="tasks" value={byNote ? "by-note" : "by-date"}
                  options={[{ key: "by-date", label: "По сроку" }, { key: "by-note", label: "По заметке" }]}
                  onChange={mode => {
                    setByNote(mode === "by-note");
                    setCollapsed(new Set());
                    closeFilters();
                  }} />
              </View>
            </>
          )}
          {(list.projects.size > 1 || folderId) ? <Action colors={colors} icon="folder" label="Заметка"
            detail={folderId ? currentFolder : "Все заметки"} testID="filter-by-folder" onPress={() => setPick("folder")} /> : null}
          {(list.people.size || personId) ? <Action colors={colors} icon="user" label="Исполнитель"
            detail={personId ? currentPerson : "Все задачи"} testID="filter-by-person" onPress={() => setPick("person")} /> : null}
          <Text style={[controls.caption, { color: colors.muted }]}>Срок</Text>
          {(Object.keys(timeScopes) as TimeFilter[]).map((key) => (
            <Action
              colors={colors}
              key={key}
              label={timeScopes[key]}
              icon={key === scope ? "check" : "calendar"}
              testID={"tasks-" + key}
              onPress={() => {
                setScope(key);
                if (key === "overdue") setFilter("open");
                setFilters(false);
                setCollapsed(new Set());
              }}
            />
          ))}
          {hasFilters && <Action colors={colors} label="Сбросить фильтры" icon="x" testID="reset-filters"
            onPress={() => { reset(); closeFilters(); }} />}
        </Sheet>
      )}
      {active && (adding || editing) && (
        <TaskSheet
          colors={colors}
          repository={repository}
          task={editing ?? undefined}
          initialStatus={adding ?? undefined}
          parentId={adding && notesById.has(folderId) ? folderId : undefined}
          initialAssignee={adding && personId !== "none" ? personId : undefined}
          close={close}
          onOpen={onOpen}
          onSaved={patch => {
            setNotice("");
            if (board && patch.status && (adding || patch.status !== editing?.status)) {
              setShowColumn({ status: patch.status });
            }
            if (!adding) return;
            // Keep the board in context. Only clear constraints that hide the new task.
            setCollapsed(new Set());
            setSearch(false);
            setQuery("");
            if (folderId && !notesById.has(folderId) && folderId !== standalone.id) setFolderId("");
            const who = patch.assignment?.target?.id ?? "none";
            if (personId && who !== personId) setPersonId("");
            const done = patch.status === "done";
            if ((filter === "open" && done) || (filter === "done" && !done)) setFilter("all");
            if (!matchesTime(scope, patch.date ?? null, done, today)) setScope("any");
          }}
        />
      )}
    </View>
  );
}

function TaskFacet({ colors, title, kind, options, onSelect, close }: {
  colors: AppColors;
  title: string;
  kind: "person" | "folder";
  options: ReadonlyMap<string, string>;
  onSelect: (id: string) => void;
  close: () => void;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(30);
  const rows = [...options].filter(([, label]) => label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return (
    <Sheet colors={colors} title={title} close={close}>
      {options.size > 6 && <Field colors={colors} value={query} onChangeText={setQuery}
        placeholder="Найти" accessibilityLabel="Найти" autoCorrect={false} />}
      {!query && <Action colors={colors} label={kind === "folder" ? "Все заметки" : "Все задачи"}
        icon="list" onPress={() => onSelect("")} />}
      {kind === "person" && !query && <Action colors={colors} label="Без исполнителя"
        icon="minus" testID="facet-unassigned" onPress={() => onSelect("none")} />}
      {rows.slice(0, limit).map(([id, label]) => <Action key={id} colors={colors} label={label}
        icon={kind === "folder" ? "folder" : "user"} testID={"facet-" + id} onPress={() => onSelect(id)} />)}
      {!rows.length && !!query && <Text style={{ color: colors.muted }}>Нет совпадений</Text>}
      {rows.length > limit && <More colors={colors} onPress={() => setLimit(n => n + 30)} />}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 21, paddingBottom: 96 },
  empty: { alignItems: "center", paddingHorizontal: 14, paddingTop: 52, gap: 12 },
  emptyTitle: { fontSize: 20, fontWeight: "700", textAlign: "center" },
  emptyBody: { fontSize: 15, lineHeight: 22, textAlign: "center", maxWidth: 330 },
  result: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 15,
  },
  resultTitle: { fontSize: 17, lineHeight: 22, fontWeight: "600", flex: 1 },
  origin: { flexDirection: "row", gap: 4, alignItems: "center", minHeight: 28, paddingBottom: 3 },
  properties: {
    minWidth: 44,
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    borderRadius: 10,
  },
  task: { flexDirection: "row", alignItems: "center", gap: 5, paddingBottom: StyleSheet.hairlineWidth },
  taskDivider: { position: "absolute", bottom: 0, left: taskCheckInset, right: 0, height: StyleSheet.hairlineWidth },
});
