import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { addDays, dailyNoteDate, localDateKey } from "./daily";
import { Action, Choice, controls, DateChoice, Field, Sheet } from "./Controls";
import { haptic, Icon, IconButton, webA11y } from "./Ui";
import type { AppColors } from "./theme";
import {
  dayLabel,
  normalize,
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
import { eventForNote } from "./agenda";

function More({ colors, onPress }: { colors: AppColors; onPress: () => void }) {
  return <Action colors={colors} label="Показать ещё" onPress={onPress} icon="plus" />;
}

export function SearchResults({
  rows,
  query,
  colors,
  onOpen,
  browse = false,
  onCreate,
}: {
  rows: IndexedNote[];
  query: string;
  colors: AppColors;
  onOpen: OpenSource;
  browse?: boolean;
  onCreate?: () => void;
}) {
  const [scope, setScope] = useState<Scope>(browse ? "notes" : "all");
  const [limit, setLimit] = useState(40);
  const deferred = useDeferredValue(query);
  const items = useMemo(() => searchNotes(rows, deferred, scope), [rows, deferred, scope]);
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
        testID={browse ? "notes-overview" : "search-results"}
        contentContainerStyle={styles.content}
      >
        <View style={[controls.row, { justifyContent: "space-between", marginBottom: 14 }]}>
          <Text style={[controls.pageTitle, { color: colors.text }]}>
            {browse ? "Заметки" : query.trim() ? "Результаты" : "Недавние"}
          </Text>
          {browse && onCreate ? (
            <Choice colors={colors} icon="square-pen" label="Создать" onPress={onCreate} />
          ) : (
            <Text accessibilityLiveRegion="polite" style={{ color: colors.muted, fontSize: 15 }}>
              {items.length}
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
        {!items.length && (
          <View style={styles.empty}>
            <Icon name={query.trim() ? "search" : "file"} color={colors.muted} size={29} />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>
              {query.trim() ? "Ничего не найдено" : "Здесь пока пусто"}
            </Text>
            <Text style={[styles.emptyBody, { color: colors.muted }]}>
              {query.trim()
                ? "Попробуй другое слово или убери фильтр."
                : scope === "favorites"
                  ? "Добавь заметку в избранное через меню редактора."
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
            : types.has("meetings")
              ? "calendar"
              : types.has("photos")
                ? "image"
                : types.has("voice")
                  ? "mic"
                  : "file";
          return (
            <Pressable
              key={note.id}
              testID={"result-" + note.id}
              accessibilityRole="button"
              accessibilityLabel={title}
              onPress={() => onOpen(note.id, { query: deferred })}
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
        })}
        {items.length > limit && <More colors={colors} onPress={() => setLimit((n) => n + 60)} />}
      </ScrollView>
    </View>
  );
}

const taskScopes = {
  open: "Активные",
  now: "Сегодня",
  upcoming: "Впереди",
  unscheduled: "Без даты",
  done: "Готово",
};
type Filter = keyof typeof taskScopes;
export function taskGroup(task: Task, today: string) {
  if (task.checked) return "Выполнены";
  if (task.date && task.date < today) return "Просрочены";
  if (task.pinned) return "Важные";
  if (!task.date) return "Без даты";
  if (task.date === today) return "Сегодня";
  return task.date === addDays(today, 1) ? "Завтра" : dayLabel(task.date);
}

function taskSource(task: Task, today: string) {
  const date = task.date;
  const short = (value: string) =>
    value.slice(0, 4) === today.slice(0, 4) ? dayLabel(value).replace(/ \d{4}$/, "") : dayLabel(value);
  const due = !date
    ? "Без даты"
    : date === today
      ? "Сегодня"
      : date === addDays(today, 1)
        ? "Завтра"
        : short(date);
  if (task.sourceDay === date && date) return "Заметка дня · " + short(date);
  if (task.sourceDay) return due + " · из заметки за " + short(task.sourceDay);
  return date ? due + " · " + task.source : task.source;
}

export function Check({
  task,
  colors,
  onPress,
  testID,
  disabled,
}: {
  task: Pick<Task, "checked" | "text">;
  colors: AppColors;
  onPress: () => void;
  testID?: string;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole={Platform.OS === "macos" ? "button" : "checkbox"}
      testID={testID}
      accessibilityLabel={task.text}
      accessibilityState={{ checked: task.checked, disabled }}
      disabled={disabled}
      {...webA11y({ checked: task.checked, disabled })}
      onPress={() => {
        haptic();
        onPress();
      }}
      style={({ pressed }) => [styles.check, { opacity: pressed ? 0.6 : 1 }]}
    >
      <View
        style={[
          styles.box,
          {
            backgroundColor: task.checked ? colors.lime : "transparent",
            borderColor: task.checked ? colors.lime : colors.muted,
          },
        ]}
      >
        {task.checked && <Icon name="check" color={colors.onLime} size={16} />}
      </View>
    </Pressable>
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
  const [filter, setFilter] = useState<Filter>("open");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(60);
  const [editing, setEditing] = useState<Task | null>(null);
  const [draft, setDraft] = useState("");
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const [due, setDue] = useState<string | null>(today);
  const [pin, setPin] = useState(false);
  const [notice, setNotice] = useState("");
  const [byNote, setByNote] = useState(false);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const deferred = useDeferredValue(query);
  const notes = repository.getSnapshot().notes;
  const folders = useMemo(() => taskFolders(notes), [notes]);
  const ordered = useMemo(() => [...tasks].sort(taskOrder), [tasks]);
  const list = useMemo(() => {
    const terms = termsFor(deferred);
    const groups = new Map<string, { label: string; tasks: Task[] }>();
    let completed = 0,
      total = 0;
    for (const task of ordered) {
      if (task.checked) completed++;
      if (
        task.checked !== (filter === "done") ||
        (filter === "now" && !(task.date && task.date <= today)) ||
        (filter === "upcoming" && !(task.date && task.date > today)) ||
        (filter === "unscheduled" && task.date)
      )
        continue;
      const folder = folders.get(task.noteId);
      if (terms.length) {
        const match = normalize(task.text + " " + task.source + " " + (folder?.label || ""));
        if (!terms.every((term) => match.includes(term))) continue;
      }
      const label = byNote && folder ? folder.label : taskGroup(task, today);
      const key = byNote && folder ? folder.id : label;
      const group = groups.get(key) ?? { label, tasks: [] };
      group.tasks.push(task);
      groups.set(key, group);
      total++;
    }
    return { groups, completed, total };
  }, [ordered, folders, filter, byNote, deferred, today]);
  const { completed, total } = list;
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
  useEffect(() => setLimit(60), [filter, query, byNote]);
  useEffect(() => {
    if (openDue && active) {
      setQuery("");
      setByNote(false);
      setFilter("now");
      setCollapsed(new Set());
      clearOpenDue();
    }
  }, [openDue, active, clearOpenDue]);
  const [full, setFull] = useState(false);
  const close = () => {
    setFull(false);
    Keyboard.dismiss();
    setEditing(null);
    setAdding(false);
  };
  const update = (task: Task, patch: TaskPatch) => {
    setNotice(repository.patchTask(task, patch) ? "" : "Задача изменилась. Выбери её ещё раз.");
  };
  const save = (text = editing ? title : draft) => {
    if (editing) {
      if (editing.canRename && !text.trim()) return;
      update(editing, { date: due, pinned: pin, ...(editing.canRename ? { text } : {}) });
    } else if (text.trim()) {
      if (!repository.addDailyTask(due || today, text, { undated: due === null, pinned: pin }))
        return setFull(true);
      setDraft("");
      setQuery("");
      setFilter("open");
    } else return;
    close();
  };
  return (
    <View style={controls.page}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        testID="tasks-list"
        contentContainerStyle={styles.content}
      >
        <View style={[controls.row, { marginBottom: 17 }]}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={[controls.pageTitle, { color: colors.text }]}>Задачи</Text>
            <Text style={{ color: colors.muted, fontSize: 14 }} testID="tasks-count">
              {tasks.length - completed} в работе · {completed} готово
            </Text>
          </View>
          {tasks.length > 1 && (
            <Choice
              colors={colors}
              label="По заметкам"
              icon="folder"
              selected={byNote}
              testID="tasks-by-note"
              onPress={() => {
                setByNote((v) => !v);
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
            style={{ backgroundColor: colors.lime }}
            iconColor={colors.onLime}
            onPress={() => {
              setDue(today);
              setPin(false);
              setAdding(true);
            }}
          />
        </View>
        <Field
          colors={colors}
          accessibilityLabel="Найти задачу"
          value={query}
          onChangeText={setQuery}
          placeholder="Задача или заметка"
          autoCorrect={false}
          testID="task-query"
        />
        <View style={[controls.wrap, { marginTop: 12, marginBottom: 6 }]}>
          {(Object.keys(taskScopes) as Filter[]).map((key) => (
            <Choice
              key={key}
              label={taskScopes[key]}
              selected={filter === key}
              colors={colors}
              testID={"tasks-" + key}
              onPress={() => setFilter(key)}
            />
          ))}
        </View>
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
              <View
                key={task.key}
                testID={"task-" + task.key}
                style={[styles.task, { borderColor: colors.line }]}
              >
                <Check colors={colors} task={task} onPress={() => update(task, { checked: !task.checked })} />
                <Pressable
                  style={{ flex: 1, paddingVertical: 12, gap: 4 }}
                  accessibilityRole="button"
                  accessibilityLabel={"Открыть источник " + task.source}
                  onPress={() => onOpen(task.noteId, { task })}
                >
                  <Text
                    style={{
                      color: task.checked ? colors.muted : colors.text,
                      textDecorationLine: task.checked ? "line-through" : "none",
                      fontSize: 16,
                      lineHeight: 22,
                    }}
                  >
                    {task.text}
                  </Text>
                  <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 13, lineHeight: 18 }}>
                    {taskSource(task, today)}
                  </Text>
                </Pressable>
                {task.pinned && <Icon name="pin" color={colors.accent} size={16} />}
                <IconButton
                  name="more-horizontal"
                  colors={colors}
                  label={"Настроить задачу " + task.text}
                  onPress={() => {
                    setEditing(task);
                    setTitle(task.text);
                    setDue(task.date);
                    setPin(task.pinned);
                  }}
                />
              </View>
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
                : "Создай задачу здесь или добавь чек-лист в любой заметке. Отметки синхронизируются."}
            </Text>
          </View>
        )}
        {more && <More colors={colors} onPress={() => setLimit((n) => n + 60)} />}
      </ScrollView>
      {active && (adding || editing) && (
        <Sheet
          colors={colors}
          close={close}
          title={adding ? "Новая задача" : "Задача"}
          footer={
            <Action
              colors={colors}
              onPress={() => save()}
              primary
              label={adding ? "Добавить" : "Сохранить"}
              disabled={adding ? !draft.trim() : Boolean(editing?.canRename && !title.trim())}
              testID="save-task"
            />
          }
        >
          {editing ? (
            editing.canRename ? (
              <Field
                colors={colors}
                draft
                testID="task-rename"
                value={title}
                onChangeText={setTitle}
                accessibilityLabel="Текст задачи"
                onSubmitEditing={({ nativeEvent }) => save(nativeEvent.text)}
              />
            ) : (
              <Text style={{ fontSize: 17, lineHeight: 23, color: colors.text }}>{editing.text}</Text>
            )
          ) : (
            <Field
              colors={colors}
              draft
              testID="task-title"
              value={draft}
              onChangeText={setDraft}
              onSubmitEditing={({ nativeEvent }) => save(nativeEvent.text)}
              accessibilityLabel="Текст задачи"
              placeholder="Что нужно сделать?"
              autoFocus
            />
          )}
          {full && (
            <Text accessibilityRole="alert" style={{ color: colors.danger }}>
              Не хватило места в заметке. Сократи текст или выбери другой день.
            </Text>
          )}
          <Text style={[controls.caption, { color: colors.muted }]}>Срок</Text>
          <DateChoice colors={colors} value={due} onChange={setDue} allowClear />
          <View style={controls.wrap}>
            <Choice
              label="Важная"
              icon="pin"
              colors={colors}
              selected={pin}
              onPress={() => setPin((v) => !v)}
            />
          </View>
          {adding && !due && (
            <Text style={[controls.caption, { color: colors.muted }]}>
              Источник — сегодняшняя заметка. Задача появится в списке «Без даты».
            </Text>
          )}
          {editing && (
            <Action
              label="Открыть заметку"
              icon="arrow-up-right"
              colors={colors}
              detail={editing.source}
              onPress={() => {
                close();
                onOpen(editing.noteId);
              }}
            />
          )}
        </Sheet>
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
  task: { flexDirection: "row", alignItems: "center", gap: 5, borderBottomWidth: StyleSheet.hairlineWidth },
  check: { width: 40, minHeight: 44, justifyContent: "center", alignItems: "center", marginLeft: -8 },
  box: {
    borderWidth: 1.5,
    width: 22,
    height: 22,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
});
