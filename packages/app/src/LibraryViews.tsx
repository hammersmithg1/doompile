import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { addDays, dailyNoteDate, localDateKey } from "./daily";
import { SwipeActions } from "./SwipeActions";
import { ListUndo } from "./UndoDeletion";
import { deadline, Segment, TaskCheck, TaskSheet } from "./TaskProperties";
import { Action, Choice, controls, Field, Sheet } from "./Controls";
import { Icon, IconButton, webA11y } from "./Ui";
import type { AppColors } from "./theme";
import {
  dayLabel,
  taskSearchHit,
  scopes,
  searchNotes,
  taskOrder,
  taskFolders,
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
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        directionalLockEnabled
        testID={browse ? "notes-overview" : "search-results"}
        contentContainerStyle={styles.content}
      >
        <View style={[controls.row, { justifyContent: "space-between", marginBottom: 14 }]}>
          <Text style={[controls.pageTitle, { color: colors.text }]}>
            {scope === "tasks" ? "Задачи" : browse ? "Заметки" : query.trim() ? "Результаты" : "Недавние"}
          </Text>
          <ListUndo />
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
        {items.slice(0, limit).map((item) => {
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
              <Icon name="chevron-right" color={colors.muted} size={16} />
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
        })}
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
      </ScrollView>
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
const timeScopes = {
  any: "Любой срок",
  now: "Сегодня и просроченные",
  overdue: "Просроченные",
  upcoming: "Предстоящие",
  unscheduled: "Без срока",
};
type Filter = keyof typeof taskScopes;
type TimeFilter = keyof typeof timeScopes;
export function taskGroup(task: Task, today: string) {
  if (task.checked) return "Выполнены";
  if (task.date && task.date < today) return "Просрочены";
  if (task.pinned) return "Важные";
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
  const pin = task.pinned ? "Открепить" : "Закрепить";
  const toggle = () => update(task, { checked: !task.checked });
  return (
    <SwipeActions
      colors={colors}
      hoverActions={false}
      open={() => open(task)}
      menu={() => setEditing(task)}
      menuLabel="Свойства задачи"
      right={{
        icon: task.checked ? "undo2" : "check",
        label: task.checked ? "Вернуть в работу" : "Выполнить",
        hint: task.checked ? "Вернуть" : "Готово",
        run: toggle,
      }}
      left={{
        icon: "pin",
        label: pin,
        hint: pin,
        run: () => update(task, { pinned: !task.pinned }),
      }}
    >
      {(control) => (
        <View
          testID={"task-" + task.key}
          style={[styles.task, { borderColor: colors.line, backgroundColor: colors.background }]}
        >
          <TaskCheck colors={colors} task={task} onPress={toggle} />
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
              {!!task.excerpt && (
                <Text
                  numberOfLines={2}
                  style={{ color: colors.muted, fontSize: 14, lineHeight: 19, marginVertical: 3 }}
                >
                  {task.excerpt}
                </Text>
              )}
            </Pressable>
            {!!task.path ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={"Открыть источник " + task.source}
                onPress={() => onOpen(task.noteId, { task })}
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
            accessibilityLabel={"Настроить задачу " + task.text + ", " + deadline(task.date, today)}
            onPress={() => setEditing(task)}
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
        </View>
      )}
    </SwipeActions>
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
  const [filter, setFilter] = useState<Filter>("all");
  const [scope, setScope] = useState<TimeFilter>("any");
  const [filters, setFilters] = useState(false);
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(60);
  const actions = useTaskActions(repository, onOpen);
  const { editing, setEditing, notice, setNotice } = actions;
  const [adding, setAdding] = useState(false);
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
    let total = 0;
    for (const task of ordered) {
      const folder =
        !task.path && !notesById.get(task.noteId)?.content.attrs?.parentId
          ? { id: "standalone", label: "Самостоятельные" }
          : folders.get(task.noteId);
      const hit = taskSearchHit(
        task,
        terms,
        folder?.label,
        task.pageId ? notesById.get(task.pageId) : undefined,
      );
      if (!hit) continue;
      if (
        (scope === "now" && !(task.date === today || (!task.checked && task.date && task.date < today))) ||
        (scope === "overdue" && (task.checked || !task.date || task.date >= today)) ||
        (scope === "upcoming" && !(task.date && task.date > today)) ||
        (scope === "unscheduled" && task.date)
      )
        continue;
      counts.all++;
      counts[task.checked ? "done" : "open"]++;
      if ((filter === "open" && task.checked) || (filter === "done" && !task.checked)) continue;
      const label = byNote && folder ? folder.label : taskGroup(task, today);
      const key = byNote && folder ? folder.id : label;
      const group = groups.get(key) ?? { label, tasks: [] };
      group.tasks.push(hit);
      groups.set(key, group);
      total++;
    }
    return { groups, counts, total };
  }, [ordered, folders, filter, byNote, deferred, today, scope, notesById]);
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
  useEffect(() => setLimit(60), [filter, query, byNote, scope]);
  useEffect(() => {
    if (openDue && active) {
      setQuery("");
      setByNote(false);
      setFilter("open");
      setScope("overdue");
      setSearch(false);
      setCollapsed(new Set());
      clearOpenDue();
    }
  }, [openDue, active, clearOpenDue]);
  const close = () => {
    Keyboard.dismiss();
    setEditing(null);
    setAdding(false);
  };
  const reset = () => {
    setQuery("");
    setSearch(false);
    setScope("any");
    setFilter("all");
    setByNote(false);
    setCollapsed(new Set());
  };
  return (
    <View style={controls.page}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        directionalLockEnabled
        testID="tasks-list"
        contentContainerStyle={styles.content}
      >
        <View style={[controls.row, { marginBottom: 14 }]}>
          <Text style={[controls.pageTitle, { color: colors.text, flex: 1 }]}>Задачи</Text>
          <ListUndo />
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
          {tasks.length > 1 && (
            <IconButton
              colors={colors}
              label="По заметкам"
              name="folder"
              active={byNote}
              testID="tasks-by-note"
              onPress={() => {
                setByNote(!byNote);
                setCollapsed(new Set());
              }}
            />
          )}
          <IconButton
            name="plus"
            label="Новая задача"
            colors={colors}
            testID="new-task"
            disabled={!repository.getSnapshot().ready}
            style={{ backgroundColor: colors.lime, borderRadius: 22 }}
            iconColor={colors.onLime}
            onPress={() => {
              setNotice("");
              setAdding(true);
            }}
          />
        </View>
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
        <View style={[controls.row, { marginBottom: 6 }]} testID="tasks-count">
          <Segment
            colors={colors}
            prefix="tasks"
            value={filter}
            options={(Object.keys(taskScopes) as Filter[]).map((key) => ({
              key,
              label: taskScopes[key],
              count: counts[key],
            }))}
            onChange={(key) => {
              setFilter(key);
              setCollapsed(new Set());
            }}
          />
          <IconButton
            name="settings2"
            label="Фильтр по сроку"
            testID="task-filters"
            colors={colors}
            active={scope !== "any"}
            onPress={() => {
              Keyboard.dismiss();
              setFilters(true);
            }}
          />
        </View>
        {(scope !== "any" || byNote) && (
          <View style={[controls.wrap, { marginTop: 6 }]}>
            {scope !== "any" && (
              <Choice
                colors={colors}
                label={timeScopes[scope]}
                icon="x"
                selected
                testID="clear-task-date"
                onPress={() => setScope("any")}
              />
            )}
            {byNote && (
              <Choice
                colors={colors}
                label="По заметкам"
                icon="x"
                selected
                onPress={() => {
                  setByNote(false);
                  setCollapsed(new Set());
                }}
              />
            )}
          </View>
        )}
        {Boolean(notice) && (
          <Text accessibilityRole="alert" style={{ color: colors.danger }}>
            {notice}
          </Text>
        )}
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
      </ScrollView>
      {active && filters && (
        <Sheet colors={colors} title="Срок" close={() => setFilters(false)}>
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
        </Sheet>
      )}
      {active && (adding || editing) && (
        <TaskSheet
          colors={colors}
          repository={repository}
          task={editing ?? undefined}
          close={close}
          onOpen={onOpen}
          onSaved={() => {
            setNotice("");
            if (adding) reset();
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 21, paddingTop: 19, paddingBottom: 96 },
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
  task: { flexDirection: "row", alignItems: "center", gap: 5, borderBottomWidth: StyleSheet.hairlineWidth },
});
