import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { addDays, dailyNoteDate, localDateKey } from "./daily";
import { SwipeScrollView } from "./SwipeActions";
import { TaskActions, taskCheckInset } from "./PlanActions";
import { CollapsingRows } from "./CollapsingRows";
import { deadline, Segment, TaskCheck, TaskSheet } from "./TaskProperties";
import { Action, Choice, controls, Field, Sheet } from "./Controls";
import { haptic, Icon, IconButton, webA11y } from "./Ui";
import type { AppColors } from "./theme";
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
import { assignedField } from "./person-model";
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
  const deferred = useDeferredValue(query);
  const actions = useTaskActions(repository, onOpen);
  const items = useMemo(
    () => (scope === "tasks" ? [] : searchNotes(rows, deferred, scope)),
    [rows, deferred, scope],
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
  useEffect(() => {
    setLimit(40);
  }, [scope, deferred]);
  const keys = (Object.keys(scopes) as Scope[]).filter((key) =>
    browse ? !["all", "days"].includes(key) : true,
  );
  return (
    <View style={controls.page}>
      <View style={[controls.row, { justifyContent: "space-between", minHeight: 44, paddingHorizontal: 21, paddingTop: 16, paddingBottom: 10 }]}>
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={.8} style={[controls.pageTitle, { color: colors.text, flexShrink: 1 }]}>
          {scope === "tasks" ? "Задачи" : browse ? "Заметки" : query.trim() ? "Результаты" : "Недавние"}
        </Text>
        {browse && onCreate && scope !== "tasks" ? (
          <View style={controls.row}>
            {trash}
            <Choice colors={colors} icon="square-pen" label="Создать" onPress={onCreate} />
          </View>
        ) : (
          <Text accessibilityLiveRegion="polite" style={{ color: colors.muted, fontSize: 15 }}>
            {total}
          </Text>
        )}
      </View>
      <SwipeScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        directionalLockEnabled
        testID={browse ? "notes-overview" : "search-results"}
        contentContainerStyle={styles.content}
      >
        <View style={[controls.wrap, { marginBottom: 17 }]}>
          {keys.map((key) => (
            <Choice
              key={key}
              colors={colors}
              testID={"scope-" + key}
              selected={scope === key}
              label={scopes[key]}
              onPress={() => setScope(key)}
            />
          ))}
        </View>
        {!total && (
          <View style={styles.empty}>
            <Icon name={query.trim() ? "search" : "file"} color={colors.muted} size={29} />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>
              {query.trim() ? "Ничего не найдено" : "Здесь пока пусто"}
            </Text>
            <Text style={[styles.emptyBody, { color: colors.muted }]}>
              {query.trim()
                ? "Попробуй другое слово или убери фильтр."
                : scope === "tasks"
                  ? "Добавь задачу в разделе задач или чекбокс в любой заметке."
                  : scope === "favorites"
                    ? "Смахни заметку вправо или нажми на булавку в редакторе."
                    : "Сохрани первую мысль в инбоксе или создай заметку."}
            </Text>
          </View>
        )}
        <CollapsingRows>{items.slice(0, limit).map((item) => {
          const { note, title, excerpt, types } = item;
          const day = dailyNoteDate(note);
          const plan = eventForNote(note);
          const icon = day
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
          const open = () => onOpen(note.id, { query: deferred });
          const render = (control: React.ComponentProps<typeof Pressable>) => (
            <Pressable
              key={note.id}
              testID={"result-" + note.id}
              accessibilityRole="button"
              accessibilityLabel={title}
              {...control}
              style={({ pressed }) => [
                styles.result,
                { borderColor: colors.line, backgroundColor: pressed ? colors.tool : "transparent" },
              ]}
            >
              <Icon name={icon} color={colors.muted} size={20} />
              <View style={{ flex: 1, gap: 5 }}>
                <View style={controls.row}>
                  <Text numberOfLines={2} style={[styles.resultTitle, { color: colors.text }]}>
                    {title}
                  </Text>
                  {types.has("favorites") && <Icon name="pin" color={colors.accent} size={17} />}
                </View>
                {Boolean(excerpt) && (
                  <Text numberOfLines={2} style={{ color: colors.muted, fontSize: 15, lineHeight: 21 }}>
                    {excerpt}
                  </Text>
                )}
                <Text style={{ color: colors.muted, fontSize: 12 }}>
                  {day
                    ? "Заметка дня"
                    : plan
                      ? dayLabel(plan.date) + " · " + plan.time
                      : dayLabel(localDateKey(new Date(note.updatedAt)))}
                </Text>
              </View>
              {!commands && <Icon name="chevron-right" color={colors.muted} size={16} />}
            </Pressable>
          );
          return commands ? (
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
          );
        })}</CollapsingRows>
        {scope === "tasks" && Boolean(actions.notice) && (
          <Text accessibilityRole="alert" style={{ color: colors.danger }}>
            {actions.notice}
          </Text>
        )}
        {matchingTasks.slice(0, limit).map((task) => (
          <TaskRow
            key={task.key}
            task={task}
            today={today}
            colors={colors}
            onOpen={onOpen}
            fullDate
            actions={actions}
          />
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
  const late = !!task.date && task.date < today && !task.checked;
  const showDate = !!task.date && (fullDate || late || task.checked || task.pinned);
  const toggle = () => update(task, { checked: !task.checked });
  return (
    <TaskActions
      task={task}
      colors={colors}
      menuButton={false}
      open={() => open(task)}
      menu={() => setEditing(task)}
      update={patch => update(task, patch)}
    >
      {(control, canTap) => (
        <View
          testID={"task-" + task.key}
          style={[styles.task, { backgroundColor: colors.background }]}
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
                  minHeight: task.source ? 31 : 44,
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
                  fontSize: 16,
                  lineHeight: 22,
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
                  numberOfLines={2}
                  style={{ color: colors.muted, fontSize: 14, lineHeight: 19, marginVertical: 3 }}
                >
                  {task.excerpt}
                </Text>
              )}
            </Pressable>
            {task.path || task.parentId ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={"Открыть источник " + task.source}
                onPress={() => {
                  if (!canTap()) return;
                  if (task.parentId) onOpen(task.parentId);
                  else onOpen(task.noteId, { task });
                }}
                style={styles.origin}
              >
                <Icon name="arrow-up-right" size={14} color={colors.muted} />
                <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 13, flexShrink: 1 }}>
                  {task.source}
                </Text>
              </Pressable>
            ) : task.source ? (
              <Text style={{ color: colors.muted, fontSize: 13 }}>{task.source}</Text>
            ) : null}
          </View>
          {task.pinned && <Icon name="pin" color={colors.accent} size={16} />}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={"Настроить задачу " + task.text + ", " + taskStates[task.status] + ", " + deadline(task.date, today)}
            onPress={() => { if (canTap()) setEditing(task); }}
            testID={"edit-task-" + task.key}
            style={({ pressed }) => [
              styles.properties,
              { backgroundColor: pressed ? colors.tool : "transparent" },
            ]}
          >
            {task.status === "doing" && (
              <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>В работе</Text>
            )}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Icon name="calendar" size={15} color={late ? colors.danger : colors.muted} />
              {showDate && (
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

export function TaskPanel({
  tasks,
  repository,
  colors,
  onOpen,
  today,
  active,
  openDue,
  clearOpenDue,
}: {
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
  const compact = viewport.width < 400 * Math.max(viewport.fontScale, 1);
  const [filter, setFilter] = useState<Filter>("all");
  const [scope, setScope] = useState<TimeFilter>("any");
  const [filters, setFilters] = useState(false);
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(60);
  const actions = useTaskActions(repository, onOpen);
  const { editing, setEditing, notice, setNotice } = actions;
  const [adding, setAdding] = useState<TaskStatus | null>(null);
  const [mode, setMode] = useState<"board" | "list">("list");
  const [showColumn, setShowColumn] = useState<{ status: TaskStatus }>();
  const [folderId, setFolderId] = useState("");
  const [personId, setPersonId] = useState("");
  const [pick, setPick] = useState<"folder" | "person">();
  const preference = "doompile:prefs:tasks:" + repository.key;
  const picked = useRef(false);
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

  const [byNote, setByNote] = useState(false);
  const [collapsed, setCollapsed] = useState(new Set<string>());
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
    <View style={[controls.row, { minHeight: 44, maxWidth: 470 }]} testID="tasks-count">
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
  return (
    <View style={[controls.page, { maxWidth: 1280 }]}>
      <View style={[controls.row, controls.libraryHeader, { gap: compact ? 4 : 9 }]}>
        {viewport.width >= 900 && <Text accessibilityRole="header"
          style={[controls.pageTitle, { color: colors.text, marginRight: 22 }]}>Задачи</Text>}
        <View style={[controls.row, { minHeight: 44, gap: compact ? 14 : 18, flexShrink: 1 }]}>
          {(["list", "board"] as const).map(value => {
            const selected = mode === value;
            const label = value === "list" ? "Список" : "Доска";
            const color = selected ? colors.text : colors.muted;
            return (
              <Pressable key={value} accessibilityRole="button" accessibilityLabel={label}
                accessibilityState={{ selected }} {...webA11y({ pressed: selected })}
                testID={"tasks-view-" + value} onPress={() => switchView(value)}
                style={({ pressed }) => [controls.row, { minHeight: 44, flexShrink: 1, gap: 6, opacity: pressed ? .6 : 1 }]}>
                {!compact && <Icon name={value === "list" ? "list" : "kanban"} size={18} color={color} />}
                <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={.8}
                  style={{ fontWeight: selected ? "600" : "500", fontSize: 16, flexShrink: 1, color }}>{label}</Text>
                {selected && <View style={{ position: "absolute", bottom: 1, left: 0, right: 0, height: 3,
                  borderRadius: 2, backgroundColor: colors.accent }} />}
              </Pressable>
            );
          })}
        </View>
        <View style={{ flex: 1 }} />
          <IconButton
            name="search"
            label="Поиск по задачам"
            testID="search-tasks"
            colors={colors}
            active={search}
            onPress={() => {
              setSearch(!search);
              setQuery("");
            }}
          />
          <IconButton name="list-filter" label="Фильтры и группировка" testID="task-filters"
            colors={colors} active={filters || hasFilters || (!board && byNote)}
            onPress={() => { Keyboard.dismiss(); setFilters(true); }} />
          <IconButton name="plus" label="Новая задача" testID="new-task" colors={colors}
            disabled={!repository.getSnapshot().ready} onPress={() => add("todo")}
            style={{ backgroundColor: colors.lime }} iconColor={colors.onLime} />
      </View>
      <View style={{ paddingHorizontal: 21, gap: 6, paddingBottom: 5 }}>
        {search && (
          <View style={{ marginBottom: 12 }}>
            <Field
              colors={colors}
              autoFocus
              accessibilityLabel="Найти задачу"
              value={query}
              onChangeText={setQuery}
              placeholder="Задача или источник"
              autoCorrect={false}
              testID="task-query"
            />
          </View>
        )}
          {!board && byNote && <Pressable accessibilityRole="button" testID="grouping-summary"
            accessibilityLabel="Группировка по заметке" onPress={() => setFilters(true)}
            style={[controls.row, { minHeight: 44, flexShrink: 1, gap: 4 }]}>
            <Icon name="folder" size={16} color={colors.muted} />
            <Text numberOfLines={1} style={{ fontSize: 13, flexShrink: 1, color: colors.muted }}>По заметке</Text>
          </Pressable>}
        {!board && statuses}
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
        <TaskBoard tasks={list.columns} colors={colors} today={today} add={add} showColumn={showColumn}
          edit={setEditing} open={actions.open} update={actions.update} />
      ) : (
      <SwipeScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        directionalLockEnabled
        testID="tasks-list"
        contentContainerStyle={styles.content}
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
        <Sheet colors={colors} title={board ? "Фильтры" : "Настройки списка"} close={closeFilters}>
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
