import { useState } from "react";
import { Keyboard, Platform, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Action, DialogActions, Choice, controls, DateChoice, Field, Sheet } from "./Controls";
import { LinkChoices } from "./LinkChoices";
import { PersonPicker } from "./People";
import { allowedChoice, bindChoice, type PersonChoice, usePeople } from "./ContactViews";
import { assignedField, isPerson } from "./person-model";
import { dayLabel, sourceLabel, type OpenSource, type Task, type TaskPatch } from "./library";
import { addDays, localDateKey } from "./daily";
import { taskStates, type TaskStatus } from "./task-pages";
import { Pressable, haptic, Icon, useDesktop, useHover, webA11y } from "./Ui";
import type { AppColors } from "./theme";
import type { NotesRepository } from "./repository";
import { webLink } from "../../editor/src/external-links";

export function deadline(value: string | null, today = localDateKey()) {
  if (!value) return "Без срока";
  if (value === today) return "Сегодня";
  if (value === addDays(today, 1)) return "Завтра";
  if (value === addDays(today, -1)) return "Вчера";
  return value.slice(0, 4) === today.slice(0, 4) ? dayLabel(value).replace(/ \d{4}$/, "") : dayLabel(value);
}

export function Segment<T extends string>({
  colors,
  options,
  value,
  onChange,
  prefix,
  emphasize = false,
}: {
  colors: AppColors;
  emphasize?: boolean;
  options: { key: T; label: string; count?: number }[];
  value: T;
  onChange: (value: T) => void;
  prefix: string;
}) {
  const desktop = useDesktop();
  const { width, fontScale } = useWindowDimensions();
  const compact = width < 400 * fontScale;
  const stacked =
    compact && options.some(({ count }) => count !== undefined && (count >= 100 || fontScale > 1.15));
  return (
    <View style={[styles.track, { backgroundColor: colors.tool }, desktop && { minHeight: 34, borderRadius: 9 }]}>
      {options.map(({ key, label, count }) => {
        const selected = value === key;
        return (
          <Pressable
            key={key}
            testID={prefix + "-" + key}
            accessibilityRole="button"
            accessibilityLabel={count === undefined ? label : label + ", " + count}
            accessibilityState={{ selected }}
            {...webA11y({ pressed: selected })}
            onPress={() => onChange(key)}
            style={({ pressed }) => [
              styles.segment,
              desktop && { borderRadius: 6 },
              compact && (options.length > 3 || prefix === "task-status") && { flex: label.length + 2, paddingHorizontal: 2 },
              compact && count !== undefined && { flex: label.length + 3, gap: 3 },
              stacked && { flexDirection: "column", gap: 0 },
              {
                opacity: pressed ? 0.65 : 1,
                backgroundColor: selected ? (emphasize ? colors.lime : colors.surface) : "transparent",
              },
            ]}
          >
            <Text
              adjustsFontSizeToFit
              minimumFontScale={0.85}
              numberOfLines={1}
              style={{
                color: selected ? (emphasize ? colors.onLime : colors.text) : colors.muted,
                fontSize: width < 360 ? 13 : 14,
                fontWeight: selected ? "600" : "500",
                flexShrink: 1,
              }}
            >
              {label}
            </Text>
            {count !== undefined && <Text style={{ color: colors.muted, fontSize: 12 }}>{count}</Text>}
          </Pressable>
        );
      })}
    </View>
  );
}

export function TaskCheck({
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
  const desktop = useDesktop();
  const { hovered, ...hover } = useHover();
  return (
    <Pressable
      {...(desktop ? hover : {})}
      accessibilityRole={Platform.OS === "macos" ? "button" : "checkbox"}
      testID={testID}
      accessibilityLabel={task.text}
      accessibilityState={{ checked: task.checked, disabled }}
      disabled={disabled}
      {...webA11y({ checked: task.checked, disabled })}
      {...(Platform.OS === "web" && {
        onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
          // RN Web maps Enter to onPress but handles Space only for buttons.
          if (disabled || event.defaultPrevented || event.key !== " " || event.currentTarget.tagName === "BUTTON") return;
          event.preventDefault();
          if (!event.repeat) onPress();
        },
      })}
      onPress={() => {
        haptic();
        onPress();
      }}
      style={({ pressed }) => [styles.check, { opacity: pressed ? 0.6 : 1 }]}
    >
      <TaskIndicator checked={task.checked} colors={colors} hovered={hovered} />
    </Pressable>
  );
}

export function TaskIndicator({ checked, colors, hovered = false }: {
  checked: boolean; colors: AppColors; hovered?: boolean;
}) {
  const desktop = useDesktop();
  return (
    <View
      style={[
        styles.box,
        desktop && { width: 17, height: 17, borderRadius: 5, borderWidth: 1.25 },
        {
          backgroundColor: checked ? colors.lime : hovered ? colors.limeSoft : "transparent",
          borderColor: checked ? colors.lime : hovered ? colors.accent : colors.muted,
        },
      ]}
    >
      {checked && <Icon name="check" color={colors.onLime} size={desktop ? 13 : 16} />}
    </View>
  );
}

export function TaskSheet({
  parentId,
  initialStatus = "todo",
  initialAssignee,
  task,
  colors,
  repository,
  onOpen,
  close,
  onSaved,
  inPage = false,
}: {
  task?: Task;
  parentId?: string;
  initialStatus?: TaskStatus;
  initialAssignee?: string;
  colors: AppColors;
  repository: NotesRepository;
  onOpen: OpenSource;
  close: () => void;
  onSaved?: (patch: TaskPatch) => void;
  inPage?: boolean;
}) {
  const [text, setText] = useState(task?.text ?? "");
  const [due, setDue] = useState(task?.date ?? null);
  const [pinned, setPinned] = useState(!!task?.pinned);
  const [status, setStatus] = useState<TaskStatus>(task?.status ?? initialStatus);
  const [url, setUrl] = useState(task?.sourceUrl ?? "");
  const [linkField, setLinkField] = useState(!!task?.sourceUrl);
  const { directory, notes } = usePeople();
  const [before] = useState(() => assignedField(task?.pageId ? notes.get(task.pageId) : undefined));
  const [assignee, setAssignee] = useState<PersonChoice | null | undefined>(() => {
    const person = !task && initialAssignee ? notes.get(initialAssignee) : undefined;
    if (isPerson(person)) return { title: sourceLabel(person), target: { id: person.id } };
  });
  const [picking, setPicking] = useState(false);
  const assignedId = before?.kind === "note" ? before.value : null;
  const who = assignee === undefined
    ? assignedId && (notes.get(assignedId)?.title || "Заметка недоступна")
    : assignee?.title;
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const link = webLink(url.trim());
  const canEdit = !task || (!inPage && task.canRename);
  const canDetach = !!task && inPage && !task.path &&
    !repository.getSnapshot().notes.find((n) => n.id === task.noteId)?.content.attrs?.taskSourceId;
  const save = (title = text, openPage = false) => {
    if (canEdit && !title.trim()) return;
    if (url.trim() && !link) return setError("Введи полный адрес с http:// или https://.");
    if (!allowedChoice(directory, assignee)) return setError("Доступ к контактам изменился. Выбери исполнителя заново.");
    const patch: TaskPatch = { date: due, pinned, status, sourceUrl: link?.href ?? null };
    if (assignee !== undefined) patch.assignment = { before, target: assignee?.target ?? null };
    if (task) {
      // Materialize the source first so following the link never loses edits.
      const id = openPage ? repository.openTask(task) : task.pageId;
      if (openPage && !id) return setError("Не удалось открыть задачу. Проверь исходную заметку.");
      const changed =
        !!patch.assignment ||
        status !== task.status ||
        due !== task.date ||
        pinned !== task.pinned ||
        url.trim() !== (task.sourceUrl ?? "") ||
        (canEdit && title.trim() !== task.text);
      if (changed) {
        const current =
          !task.taskId && task.path && id && !task.pageId
            ? { ...task, pageId: id, taskId: id, key: task.noteId + "/" + id }
            : { ...task, pageId: id };
        if (!repository.patchTask(current, { ...patch, ...(canEdit ? { text: title } : {}) }))
          return setError("Задача изменилась. Открой её заново, чтобы увидеть актуальные данные.");
      }
      close();
      if (openPage && id) onOpen(id);
    } else {
      if (!repository.createTask(title, patch, parentId))
        return setError("Не удалось создать задачу. Проверь заголовок и свободное место.");
      close();
    }
    bindChoice(directory, assignee);
    onSaved?.(patch);
  };
  if (picking) return (
    <PersonPicker title="Исполнитель" colors={colors} exclude={task?.pageId}
      close={() => setPicking(false)}
      onClear={who ? () => { setAssignee(assignedId ? null : undefined); setError(""); setPicking(false); } : undefined}
      onPick={choice => { setAssignee(choice); setError(""); setPicking(false); return true; }} />
  );
  if (confirm && task) {
    return (
      <Sheet colors={colors} title="Убрать из задач?" close={() => setConfirm(false)}>
        <Text style={{ color: colors.muted, fontSize: 16, lineHeight: 23 }}>
          Текст и вложения останутся в заметке. Статус, срок и ссылка на источник будут удалены.
        </Text>
        <DialogActions colors={colors} cancel={() => setConfirm(false)}>
          <Action
            colors={colors}
            icon="file-text"
            label="Оставить заметку"
            testID="confirm-note-only"
            onPress={() => {
              if (repository.removeTaskProperties(task.noteId, task)) close();
              else {
                setConfirm(false);
                setError("Не удалось изменить свойства. Открой задачу заново.");
              }
            }}
          />
        </DialogActions>
      </Sheet>
    );
  }
  return (
    <Sheet
      colors={colors}
      title={task ? "Свойства задачи" : "Новая задача"}
      close={close}
      footer={
        <DialogActions colors={colors} cancel={close} mobileCancel={false}>
          <Action
            colors={colors}
            label={task ? "Сохранить" : "Добавить"}
            testID="save-task"
            disabled={canEdit && !text.trim()}
            primary
            onPress={() => save()}
          />
        </DialogActions>
      }
    >
      {parentId && !task && (
        <Text testID="new-task-parent" numberOfLines={2} style={[controls.caption, { color: colors.muted }]}>
          В заметке «{notes.get(parentId)?.title || "Без названия"}»
        </Text>
      )}
      {!inPage &&
        (canEdit ? (
          <Field
            colors={colors}
            draft
            value={text}
            onChangeText={setText}
            maxLength={500}
            accessibilityLabel="Текст задачи"
            testID={task ? "task-rename" : "task-title"}
            placeholder="Что нужно сделать?"
            autoFocus={!task}
            onSubmitEditing={({ nativeEvent }) => save(nativeEvent.text)}
          />
        ) : (
          <Text style={{ fontSize: 17, lineHeight: 23, color: colors.text }}>{task.text}</Text>
        ))}
      {!!error && (
        <Text accessibilityRole="alert" style={{ color: colors.danger }}>
          {error}
        </Text>
      )}
      <Text style={[controls.caption, { color: colors.muted }]}>Статус</Text>
      <View style={controls.row}>
        <Segment
          colors={colors}
          emphasize
          prefix="task-status"
          value={status}
          onChange={setStatus}
          options={(Object.keys(taskStates) as TaskStatus[]).map((key) => ({
            key,
            label: taskStates[key],
          }))}
        />
      </View>
      <Text style={[controls.caption, { color: colors.muted }]}>Срок</Text>
      <DateChoice colors={colors} value={due} onChange={setDue} allowClear />
      <View style={controls.wrap}>
        <Choice
          colors={colors}
          icon={pinned ? "pin-off" : "pin"}
          label={pinned ? "Открепить" : "Закрепить"}
          testID="task-important"
          selected={pinned}
          onPress={() => setPinned(!pinned)}
        />
        <Choice colors={colors} testID="task-assignee" icon="user" selected={!!who}
          label={who ? (who.length > 25 ? who.slice(0, 24) + "…" : who) : "Исполнитель"}
          onPress={() => { Keyboard.dismiss(); setPicking(true); }} />
        {!task?.path && !linkField && (
          <Choice
            colors={colors}
            icon="link2"
            label="Ссылка на источник"
            testID="add-task-source"
            onPress={() => setLinkField(true)}
          />
        )}
      </View>
      {linkField && (
        <>
          <Field
            colors={colors}
            draft
            value={url}
            onChangeText={setUrl}
            placeholder="https://…"
            accessibilityLabel="Адрес источника"
            testID="task-url"
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
          />
          {link && <LinkChoices links={[link]} colors={colors} testID="open-task-url" />}
        </>
      )}
      {task && (!inPage || task.path || canDetach) && (
        <View style={{ borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth, marginTop: 6 }} />
      )}
      {!!task?.path && (
        <Action
          colors={colors}
          testID="task-source"
          icon="arrow-up-right"
          label="Открыть источник"
          detail={task.source}
          onPress={() => {
            close();
            onOpen(task.noteId, { task });
          }}
        />
      )}
      {canDetach && (
          <Action
            colors={colors}
            label="Убрать из задач"
            icon="minus"
            testID="note-only"
            onPress={() => setConfirm(true)}
          />
        )}
      {task && !inPage && (
        <Action
          colors={colors}
          icon="file-text"
          label="Открыть как заметку"
          testID="task-page"
          onPress={() => save(text, true)}
        />
      )}
    </Sheet>
  );
}

export function TaskContext({
  task,
  colors,
  repository,
  onOpen,
}: {
  task: Task;
  colors: AppColors;
  repository: NotesRepository;
  onOpen: OpenSource;
}) {
  const [editing, setEditing] = useState<Task>();
  const desktop = useDesktop();
  const overdue = task.date && task.date < localDateKey() && !task.checked;
  return (
    <View testID="task-properties" style={[styles.context, desktop && { paddingHorizontal: 40 }]}>
      <Pressable
        testID="task-properties-edit"
        accessibilityRole="button"
        accessibilityLabel="Свойства задачи"
        style={[controls.row, { minHeight: 44, flexShrink: 1 }]}
        onPress={() => {
          Keyboard.dismiss();
          setEditing(task);
        }}
      >
        <View style={[styles.status, { backgroundColor: task.checked ? colors.limeSoft : colors.tool }]}>
          <Icon
            name={task.checked ? "circle-check" : task.status === "doing" ? "play" : "square"}
            color={task.checked ? colors.accent : colors.muted}
            size={16}
          />
          <Text style={{ fontSize: 14, fontWeight: "500", color: colors.text }}>
            {taskStates[task.status]}
          </Text>
        </View>
        <Icon name="calendar" color={overdue ? colors.danger : colors.muted} size={16} />
        <Text numberOfLines={1} style={{ color: overdue ? colors.danger : colors.text, fontSize: 14 }}>
          {deadline(task.date)}
        </Text>
        {task.pinned && <Icon name="pin" size={16} color={colors.accent} />}
      </Pressable>
      {!!task.path && (
        <Pressable
          accessibilityRole="button"
          testID="task-origin"
          accessibilityLabel={"Открыть источник " + task.source}
          onPress={() => onOpen(task.noteId, { task })}
          style={[controls.row, { minHeight: 40, flexShrink: 1 }]}
        >
          <Icon name="arrow-up-right" color={colors.accent} size={16} />
          <Text numberOfLines={1} style={{ fontSize: 14, color: colors.accent, flexShrink: 1 }}>
            {task.source}
          </Text>
        </Pressable>
      )}
      {task.sourceUrl && (
        <LinkChoices links={[webLink(task.sourceUrl)!]} colors={colors} testID="task-external-source" />
      )}
      {editing && (
        <TaskSheet
          colors={colors}
          task={editing}
          inPage
          close={() => setEditing(undefined)}
          repository={repository}
          onOpen={onOpen}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  check: { width: 44, minHeight: 44, justifyContent: "center", alignItems: "center" },
  box: {
    borderWidth: 1.5,
    width: 22,
    height: 22,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  track: {
    flexDirection: "row",
    alignItems: "stretch",
    borderRadius: 13,
    padding: 3,
    minHeight: 44,
    flex: 1,
  },
  segment: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderRadius: 10,
    paddingHorizontal: 3,
  },
  context: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    alignSelf: "center",
    maxWidth: 800,
    width: "100%",
    paddingVertical: 6,
    paddingHorizontal: 18,
    columnGap: 16,
  },
  status: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 10,
    minHeight: 32,
    borderRadius: 10,
  },
});
