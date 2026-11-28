import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AccessibilityInfo,
  Animated,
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
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type TextInputProps,
} from "react-native";
import type { EditorProps, EditorCaret, EditorViewport } from "./Workspace";
import type { Note } from "./model";
import {
  addDays,
  dailyBodyDocument,
  dailyCaptures,
  dailyNoteDate,
  dailyNoteId,
  dailyTasks,
  dateFromKey,
  emptyDailyDocument,
  localDateKey,
} from "./daily";
import type { NotesRepository } from "./repository";
import type { AppColors } from "./theme";
import { haptic, Icon, IconButton, Rule, webA11y } from "./Ui";

const DraftInput = forwardRef<TextInput, TextInputProps>(function DraftInput(
  { value, ...props },
  ref,
) {
  // Native text stays owned by the input while editing. Echoing each draft
  // render back into UIKit can overwrite keystrokes that are still arriving.
  const initialValue = useRef(value ?? props.defaultValue);
  return (
    <TextInput
      {...props}
      ref={ref}
      value={Platform.OS === "web" ? value : undefined}
      defaultValue={
        Platform.OS === "web" ? props.defaultValue : initialValue.current
      }
    />
  );
});

const weekDays = ["ПН", "ВТ", "СР", "ЧТ", "ПТ", "СБ", "ВС"];
const monthFormat = new Intl.DateTimeFormat("ru", {
  month: "long",
  year: "numeric",
});
const dayFormat = new Intl.DateTimeFormat("ru", {
  weekday: "long",
  day: "numeric",
  month: "long",
});
function weekStart(date: string) {
  const day = dateFromKey(date).getDay();
  return addDays(date, -(day || 7) + 1);
}
const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function DateHeader({
  date,
  onSelect,
  colors,
  marked,
}: {
  date: string;
  onSelect: (day: string) => void;
  colors: AppColors;
  marked: Set<string>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [month, setMonth] = useState(date.slice(0, 7));
  const height = useRef(new Animated.Value(0)).current;
  const [reduce, setReduce] = useState(false);
  const monthDrag = useRef(0);
  const monthOffset = useRef(new Animated.Value(0)).current;
  const reduced = useRef(reduce);
  reduced.current = reduce;
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduce);
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduce,
    );
    return () => sub.remove();
  }, []);
  useEffect(() => {
    setMonth(date.slice(0, 7));
  }, [date]);
  useEffect(() => {
    const animation = Animated.timing(height, {
      toValue: expanded ? 1 : 0,
      duration: reduce ? 0 : 240,
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [expanded, height, reduce]);
  const shiftMonth = (amount: number) => {
    const value = dateFromKey(`${month}-01`);
    value.setMonth(value.getMonth() + amount);
    setMonth(localDateKey(value).slice(0, 7));
    monthOffset.setValue(reduce ? 0 : amount * 36);
    Animated.timing(monthOffset, {
      toValue: 0,
      duration: reduce ? 0 : 220,
      useNativeDriver: false,
    }).start();
    haptic();
  };
  const shiftRef = useRef(shiftMonth);
  shiftRef.current = shiftMonth;
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) =>
        Math.abs(g.dx) > 16 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
      onPanResponderGrant: () => {
        monthDrag.current = 0;
      },
      onPanResponderMove: (_, g) => {
        monthDrag.current = g.dx;
        if (!reduced.current)
          monthOffset.setValue(Math.max(-48, Math.min(48, g.dx * 0.4)));
      },
      onPanResponderTerminate: () => {
        monthOffset.setValue(0);
      },
      onPanResponderRelease: () => {
        if (Math.abs(monthDrag.current) > 55)
          shiftRef.current(monthDrag.current < 0 ? 1 : -1);
        else
          Animated.spring(monthOffset, {
            toValue: 0,
            useNativeDriver: false,
          }).start();
      },
    }),
  ).current;
  const first = weekStart(`${month}-01`);
  const row = (start: string, count: number) =>
    Array.from({ length: count }, (_, index) => {
      const day = addDays(start, index);
      const selected = date === day;
      const today = localDateKey() === day;
      const monthView = count === 42;
      const hidden = monthView ? !expanded : expanded;
      return (
        <Pressable
          key={day}
          accessibilityRole="button"
          accessibilityLabel={dayFormat.format(dateFromKey(day))}
          disabled={hidden}
          accessibilityState={{ selected, disabled: hidden }}
          {...webA11y({ pressed: selected, disabled: hidden })}
          testID={hidden ? undefined : `date-${day}`}
          onPress={() => {
            haptic();
            onSelect(day);
          }}
          style={s.dateCell}
        >
          <View
            style={[
              s.dateNumber,
              {
                backgroundColor: selected ? colors.tool : "transparent",
                borderColor: today && !selected ? colors.line : "transparent",
              },
            ]}
          >
            <Text
              style={{
                color:
                  monthView && day.slice(0, 7) !== month
                    ? colors.muted
                    : colors.text,
                fontSize: 17,
                fontWeight: selected ? "700" : "400",
              }}
            >
              {dateFromKey(day).getDate()}
            </Text>
          </View>
          <View
            style={[
              s.dateDot,
              {
                backgroundColor: marked.has(day)
                  ? selected
                    ? colors.text
                    : colors.muted
                  : "transparent",
              },
            ]}
          />
        </Pressable>
      );
    });
  return (
    <View style={[s.calendar, { backgroundColor: colors.background }]}>
      <View style={s.calendarTitle}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            expanded ? "Свернуть календарь" : "Развернуть календарь"
          }
          accessibilityState={{ expanded }}
          {...webA11y({ expanded })}
          testID="calendar-toggle"
          onPress={() => setExpanded((v) => !v)}
          style={s.monthButton}
        >
          <Icon name="calendar" color={colors.text} />
          <Text
            testID="calendar-month"
            style={[s.monthLabel, { color: colors.text }]}
          >
            {titleCase(
              monthFormat
                .format(
                  dateFromKey(`${expanded ? month : date.slice(0, 7)}-01`),
                )
                .replace(" г.", ""),
            )}
          </Text>
          <Icon
            name="chevron-right"
            color={colors.muted}
            size={17}
            rotate={expanded ? -90 : 90}
          />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          testID="calendar-today"
          onPress={() => {
            const today = localDateKey();
            setMonth(today.slice(0, 7));
            onSelect(today);
          }}
          style={s.today}
        >
          <Text style={{ color: colors.text, fontSize: 15 }}>Сегодня</Text>
        </Pressable>
      </View>
      <View style={s.weekLabels}>
        {weekDays.map((day) => (
          <Text key={day} style={[s.weekLabel, { color: colors.muted }]}>
            {day}
          </Text>
        ))}
      </View>
      <Animated.View
        testID="calendar-panel"
        style={[
          s.calendarPanel,
          {
            height: height.interpolate({
              inputRange: [0, 1],
              outputRange: [42, 294],
            }),
          },
        ]}
      >
        <Animated.View
          testID="calendar-week"
          style={[
            s.calendarLayer,
            {
              opacity: height.interpolate({
                inputRange: [0, 0.25, 1],
                outputRange: [1, 0, 0],
              }),
            },
          ]}
          pointerEvents={expanded ? "none" : "auto"}
          accessibilityElementsHidden={expanded}
          {...webA11y({ hidden: expanded })}
          importantForAccessibility={expanded ? "no-hide-descendants" : "auto"}
        >
          <View style={s.weekRow}>{row(weekStart(date), 7)}</View>
        </Animated.View>
        <Animated.View
          testID="calendar-month-view"
          style={[
            s.calendarLayer,
            {
              opacity: height.interpolate({
                inputRange: [0, 0.25, 1],
                outputRange: [0, 0, 1],
              }),
            },
          ]}
          pointerEvents={expanded ? "auto" : "none"}
          accessibilityElementsHidden={!expanded}
          {...webA11y({ hidden: !expanded })}
          importantForAccessibility={expanded ? "auto" : "no-hide-descendants"}
        >
          <View {...pan.panHandlers}>
            <View style={s.monthArrows}>
              <IconButton
                colors={colors}
                name="chevron-right"
                label="Предыдущий месяц"
                testID="previous-month"
                disabled={!expanded}
                onPress={() => shiftMonth(-1)}
                style={{ transform: [{ rotate: "180deg" }] }}
              />
              <IconButton
                colors={colors}
                name="chevron-right"
                label="Следующий месяц"
                testID="next-month"
                disabled={!expanded}
                onPress={() => shiftMonth(1)}
              />
            </View>
            <Animated.View
              style={[
                s.monthGrid,
                { transform: [{ translateX: monthOffset }] },
              ]}
            >
              {row(first, 42)}
            </Animated.View>
          </View>
        </Animated.View>
      </Animated.View>
      <Rule colors={colors} />
    </View>
  );
}

function Day({
  date,
  note,
  colors,
  dark,
  repository,
  renderEditor,
  onOpen,
  task,
  onTask,
  taskInput,
  onTaskInput,
  onScrollAttempt,
  onCaret,
  visibleViewport,
  disabled,
}: {
  date: string;
  note?: Note;
  colors: AppColors;
  dark: boolean;
  repository: NotesRepository;
  renderEditor: (props: EditorProps) => ReactNode;
  onOpen: (id: string) => void;
  task: string;
  onTask: (value: string) => void;
  taskInput: boolean;
  onTaskInput: (value: boolean) => void;
  onScrollAttempt: (deltaY: number) => void;
  onCaret: (date: string, anchor: View, caret: EditorCaret) => void;
  visibleViewport?: EditorViewport;
  disabled: boolean;
}) {
  const bodyAnchor = useRef<View>(null);
  const tasks = dailyTasks(note);
  const captures = dailyCaptures(note);
  const bodyNote: Note = {
    id: note?.id ?? dailyNoteId(date),
    title: "",
    content: dailyBodyDocument(note ?? { content: emptyDailyDocument(date) }),
    preview: "",
    createdAt: note?.createdAt ?? `${date}T12:00:00.000Z`,
    updatedAt: note?.updatedAt ?? `${date}T12:00:00.000Z`,
    revision: note?.revision ?? 0,
    deletedAt: null,
  };
  function addTask() {
    if (disabled || !task.trim()) return;
    repository.addDailyTask(date, task.trim());
    onTask("");
    onTaskInput(false);
  }
  return (
    <View style={s.day}>
      <View style={s.dayHeading}>
        <Text testID="daily-date" style={[s.dayLabel, { color: colors.muted }]}>
          {titleCase(dayFormat.format(dateFromKey(date)))}
        </Text>
        <IconButton
          colors={colors}
          name="arrow-up-right"
          label="Открыть заметку дня"
          testID={`daily-open-note-${date}`}
          disabled={disabled}
          onPress={() => onOpen(repository.ensureDaily(date))}
        />
      </View>
      <View style={s.sectionHeading}>
        <Text style={[s.sectionTitle, { color: colors.text }]}>
          Задачи на день
        </Text>
        <View style={s.taskTools}>
          {tasks.length > 0 && (
            <Text style={{ color: colors.muted, fontSize: 13 }}>
              {tasks.filter((t) => t.checked).length} из {tasks.length}
            </Text>
          )}
          <IconButton
            colors={colors}
            name="plus"
            label="Добавить задачу"
            testID={`add-task-${date}`}
            disabled={disabled}
            onPress={() => onTaskInput(!taskInput)}
          />
        </View>
      </View>
      {tasks.map((task) => (
        <Pressable
          key={task.id}
          accessibilityRole={
            // Fabric on macOS leaves checkbox-only views disabled; use its button trait.
            Platform.OS === "macos" ? "button" : "checkbox"
          }
          disabled={disabled}
          accessibilityState={{ checked: task.checked, disabled }}
          {...webA11y({ checked: task.checked, disabled })}
          accessibilityLabel={task.text}
          onPress={() => {
            haptic();
            repository.toggleDailyTask(date, task.id);
          }}
          style={s.taskRow}
        >
          <View
            style={[
              s.checkbox,
              {
                borderColor: task.checked ? colors.lime : colors.muted,
                backgroundColor: task.checked ? colors.lime : "transparent",
              },
            ]}
          >
            {task.checked && (
              <Icon name="check" size={16} color={colors.onLime} />
            )}
          </View>
          <Text
            style={[
              s.taskText,
              {
                color: task.checked ? colors.muted : colors.text,
                textDecorationLine: task.checked ? "line-through" : "none",
              },
            ]}
          >
            {task.text}
          </Text>
        </Pressable>
      ))}
      {!tasks.length && !taskInput && (
        <Text style={[s.emptyText, { color: colors.muted }]}>
          {date === localDateKey()
            ? "Что важно сделать сегодня?"
            : "Что важно сделать в этот день?"}
        </Text>
      )}
      {taskInput && (
        <View style={s.taskEntry}>
          <DraftInput
            autoFocus
            testID="daily-task-input"
            editable={!disabled}
            accessibilityLabel="Новая задача"
            placeholder="Что нужно сделать?"
            placeholderTextColor={colors.muted}
            value={task}
            onChangeText={onTask}
            onSubmitEditing={addTask}
            style={[
              s.taskField,
              { color: colors.text, borderColor: colors.line },
            ]}
          />
          <IconButton
            name="check"
            label="Сохранить задачу"
            testID="save-daily-task"
            disabled={disabled}
            colors={colors}
            onPress={addTask}
          />
        </View>
      )}
      <View style={s.sectionRule}>
        <Rule colors={colors} />
      </View>
      <Text style={[s.sectionTitle, { color: colors.text, marginBottom: 8 }]}>
        Заметка дня · PREVIEW
      </Text>
      <View ref={bodyAnchor} collapsable={false}>
      {renderEditor({
        note: bodyNote,
        dark,
        autoFocus: false,
        embedded: true,
        readOnly: disabled,
        onScrollAttempt,
        visibleViewport,
        onCaretChange: Platform.OS === "ios" ? (caret) => {
          if (bodyAnchor.current) onCaret(date, bodyAnchor.current, caret);
        } : undefined,
        placeholder: "Продолжить мысль…",
        onChange: (content) => repository.updateDailyBody(date, content),
      })}
      </View>
      <View style={s.sectionRule}>
        <Rule colors={colors} />
      </View>
      <View style={s.sectionHeading}>
        <View style={s.inboxTitle}>
          <Text style={[s.sectionTitle, { color: colors.text }]}>Инбокс</Text>
          {captures.length > 0 && (
            <View style={[s.badge, { backgroundColor: colors.tool }]}>
              <Text style={{ color: colors.text, fontSize: 13 }}>
                {captures.length}
              </Text>
            </View>
          )}
        </View>
        <Text style={{ color: colors.muted, fontSize: 13 }}>За день</Text>
      </View>
      {!captures.length && (
        <Text style={[s.emptyText, { color: colors.muted }]}>
          Быстрые мысли останутся здесь.
        </Text>
      )}
      {[...captures].reverse().map((capture) => (
        <Pressable
          key={capture.id}
          testID={`daily-capture-${capture.id}`}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={capture.text}
          onPress={() => onOpen(repository.ensureDaily(date))}
          style={[s.capture, { borderBottomColor: colors.line }]}
        >
          <Icon name="file" color={colors.text} size={23} />
          <View style={s.captureContent}>
            <Text style={{ color: colors.text, fontSize: 16, lineHeight: 23 }}>
              {capture.text}
            </Text>
          </View>
          <Text style={[s.captureTime, { color: colors.muted }]}>
            {capture.capturedAt
              ? new Intl.DateTimeFormat("ru", {
                  hour: "2-digit",
                  minute: "2-digit",
                }).format(new Date(capture.capturedAt))
              : ""}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

export type DailySession = {
  date: string;
  days: string[];
  drafts: Record<string, string>;
  taskDrafts: Record<string, string>;
  taskInputs: Record<string, boolean>;
  scrollOffset: number;
};
export const initialDailySession = (): DailySession => ({
  date: localDateKey(),
  days: [localDateKey()],
  drafts: {},
  taskDrafts: {},
  taskInputs: {},
  scrollOffset: 0,
});
export function DailyInbox({
  notes,
  repository,
  renderEditor,
  colors,
  dark,
  onOpen,
  loading,
  session,
  setSession,
}: {
  notes: Note[];
  repository: NotesRepository;
  renderEditor: (props: EditorProps) => ReactNode;
  colors: AppColors;
  dark: boolean;
  onOpen: (id: string) => void;
  loading?: boolean;
  session: DailySession;
  setSession: React.Dispatch<React.SetStateAction<DailySession>>;
}) {
  const { date, days } = session;
  const draft = session.drafts[date] ?? "";
  const [inputHeight, setInputHeight] = useState(44);
  const [composerFocused, setComposerFocused] = useState(false);
  const composerRef = useRef<TextInput>(null);
  const { width: viewportWidth } = useWindowDimensions();
  useLayoutEffect(() => {
    if (Platform.OS !== "web") return;
    const input = composerRef.current as unknown as HTMLTextAreaElement | null;
    if (!input) return;
    const previousScroll = input.scrollTop;
    const caretAtEnd =
      document.activeElement === input && input.selectionEnd === draft.length;
    // Measuring auto height also shrinks after deletion; scrollHeight on a
    // fixed-height textarea can only grow. Keep the active caret in view.
    input.style.height = "auto";
    const height = Math.max(44, Math.min(140, input.scrollHeight));
    input.style.height = `${height}px`;
    input.scrollTop = caretAtEnd ? input.scrollHeight : previousScroll;
    setInputHeight(height);
  }, [draft, viewportWidth]);
  const setDate = (value: string) =>
    setSession((old) => ({ ...old, date: value }));
  const setDraft = (value: string) =>
    setSession((old) => ({ ...old, drafts: { ...old.drafts, [date]: value } }));
  const scroll = useRef<ScrollView>(null);
  const viewportHeight = useRef(0);
  const contentHeight = useRef(0);
  const positions = useRef<Record<string, number>>({});
  const offset = useRef(session.scrollOffset);
  const restoreOffset = useRef(session.scrollOffset);
  const restoreTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const atBottom = useRef(false);
  const busy = useRef(false);
  const latest = useRef({ days, date });
  latest.current = { days, date };
  const nativePull = useRef<{ active: boolean; viewport: number; content: number; inset: number; topInset: number }>({ active: false, viewport: 0, content: 0, inset: 0, topInset: 0 });
  const activeCaret = useRef<{ date: string; anchor: View; caret: EditorCaret } | null>(null);
  const [editorViewport, setEditorViewport] = useState<{ date: string; viewport: EditorViewport } | null>(null);
  const caretFrame = useRef<number | null>(null);
  const pendingCaretReveal = useRef(false);
  const caretIntent = useRef(0);
  const manualCaretScroll = useRef(false);
  const nativeDragging = useRef(false);
  const requestCaretLayoutRef = useRef<(reveal: boolean) => void>(() => {});
  const requestCaretLayout = useCallback((reveal: boolean) => {
    if (Platform.OS !== "ios") return;
    if (reveal && !manualCaretScroll.current && !nativeDragging.current) {
      pendingCaretReveal.current = true;
      caretIntent.current += 1;
    }
    if (caretFrame.current !== null) return;
    caretFrame.current = requestAnimationFrame(() => {
      caretFrame.current = null;
      const active = activeCaret.current;
      const intent = caretIntent.current;
      const feed = scroll.current?.getNativeScrollRef();
      if (!active || !feed) return;
      const current = () => activeCaret.current === active && active.caret.focused && latest.current.days.includes(active.date);
      active.anchor.measureInWindow((_x, bodyY, _width, bodyHeight) => {
        feed.measureInWindow((_feedX: number, feedY: number, _feedWidth: number, feedHeight: number) => {
          if (!current() || feedHeight <= 0) return;
          const top = Math.max(0, feedY - bodyY);
          const bottom = Math.min(bodyHeight, feedY + feedHeight - bodyY);
          if (bottom > top) {
            const viewport = { top: Math.round(top * 2) / 2, height: Math.round((bottom - top) * 2) / 2 };
            setEditorViewport((old) => old?.date === active.date && Math.abs(old.viewport.top - viewport.top) < 0.5 && Math.abs(old.viewport.height - viewport.height) < 0.5 ? old : { date: active.date, viewport });
          }
          if (!pendingCaretReveal.current || manualCaretScroll.current || nativeDragging.current) return;
          const caret = active.caret;
          // A command menu owns focus while open. Reveal its active row;
          // the native viewport hint then constrains the whole popover.
          const targetTop = bodyY + (caret.menuTop ?? caret.top);
          const targetBottom = bodyY + (caret.menuBottom ?? caret.bottom);
          const margin = Math.min(10, feedHeight / 8);
          let delta = 0;
          if (targetBottom > feedY + feedHeight - margin) delta = targetBottom - (feedY + feedHeight - margin);
          else if (targetTop < feedY + margin) delta = targetTop - (feedY + margin);
          const next = Math.max(0, Math.min(Math.max(0, contentHeight.current - feedHeight), offset.current + delta));
          if (intent === caretIntent.current) pendingCaretReveal.current = false;
          if (Math.abs(next - offset.current) > 0.5) {
            offset.current = next;
            scroll.current?.scrollTo({ y: next, animated: false });
            // Refresh the clip after our own reveal without creating a new
            // scroll intent. Every asynchronous pass rechecks the focus token.
            requestAnimationFrame(() => {
              if (current()) requestCaretLayoutRef.current(false);
            });
          }
        });
      });
    });
  }, []);
  requestCaretLayoutRef.current = requestCaretLayout;
  const onCaret = useCallback((day: string, anchor: View, caret: EditorCaret) => {
    if (Platform.OS !== "ios" || !latest.current.days.includes(day) || !Number.isFinite(caret.top) || !Number.isFinite(caret.bottom)) return;
    if (!caret.focused) {
      if (activeCaret.current?.anchor === anchor) {
        activeCaret.current = null;
        pendingCaretReveal.current = false;
        setEditorViewport(null);
      }
      return;
    }
    if (caret.reveal === false && (activeCaret.current?.anchor !== anchor || activeCaret.current.date !== day)) return;
    if (activeCaret.current?.anchor === anchor && activeCaret.current.date === day) activeCaret.current.caret = caret;
    else activeCaret.current = { date: day, anchor, caret };
    if (caret.reveal !== false && !nativeDragging.current) manualCaretScroll.current = false;
    requestCaretLayout(caret.reveal !== false);
  }, [requestCaretLayout]);
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const keyboard = Keyboard.addListener("keyboardDidShow", () => requestCaretLayout(true));
    return () => {
      keyboard.remove();
      if (caretFrame.current !== null) cancelAnimationFrame(caretFrame.current);
      activeCaret.current = null;
      pendingCaretReveal.current = false;
    };
  }, [requestCaretLayout]);
  const wheelEffort = useRef(0);
  const wheelAt = useRef(0);
  const wheelResetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const drag = useRef(new Animated.Value(0)).current;
  const [ready, setReady] = useState(false);
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduce);
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduce,
    );
    return () => sub.remove();
  }, []);
  useEffect(
    () => () => {
      if (restoreTimer.current) clearTimeout(restoreTimer.current);
      if (wheelResetTimer.current) clearTimeout(wheelResetTimer.current);
      setSession((old) => ({ ...old, scrollOffset: offset.current }));
    },
    [setSession],
  );
  const select = (day: string) => {
    activeCaret.current = null;
    pendingCaretReveal.current = false;
    manualCaretScroll.current = false;
    nativeDragging.current = false;
    setEditorViewport(null);
    nativePull.current.active = false;
    setReady(false);
    drag.setValue(0);
    restoreOffset.current = 0;
    offset.current = 0;
    setSession((old) => ({ ...old, date: day, days: [day], scrollOffset: 0 }));
    positions.current = {};
    scroll.current?.scrollTo({ y: 0, animated: false });
  };
  const append = useCallback(() => {
    if (busy.current) return;
    activeCaret.current = null;
    pendingCaretReveal.current = false;
    manualCaretScroll.current = false;
    nativeDragging.current = false;
    setEditorViewport(null);
    nativePull.current.active = false;
    busy.current = true;
    haptic();
    const previous = addDays(latest.current.days.at(-1)!, -1);
    const oldOffset = offset.current;
    setSession((old) => ({
      ...old,
      days: [...old.days, previous],
      date: previous,
    }));
    setReady(false);
    drag.setValue(0);
    wheelEffort.current = 0;
    setTimeout(() => {
      scroll.current?.scrollTo({
        y: Math.max(oldOffset, (positions.current[previous] ?? oldOffset) - 12),
        animated: !reduce,
      });
      busy.current = false;
    }, 90);
  }, [drag, reduce, setSession]);
  const appendRef = useRef(append);
  appendRef.current = append;
  const pan = useRef(
    PanResponder.create({
      onPanResponderGrant: () => {
        if (wheelResetTimer.current) clearTimeout(wheelResetTimer.current);
        wheelEffort.current = 0;
      },
      onMoveShouldSetPanResponder: (_, g) =>
        g.dy < -10 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderMove: (_, g) => {
        const effort = Math.min(90, Math.max(0, -g.dy * 0.5));
        drag.setValue(effort);
        setReady(effort >= 54);
      },
      onPanResponderRelease: (_, g) => {
        if (g.dy < -108) appendRef.current();
        else {
          setReady(false);
          Animated.spring(drag, { toValue: 0, useNativeDriver: false }).start();
        }
      },
      onPanResponderTerminate: () => {
        setReady(false);
        drag.setValue(0);
      },
    }),
  ).current;
  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
    if (restoreOffset.current > 0) return;
    offset.current = contentOffset.y;
    if (Platform.OS === "ios" && activeCaret.current) requestCaretLayout(false);
    const max = Math.max(0, contentSize.height - layoutMeasurement.height);
    atBottom.current = contentOffset.y >= max - 8;
    if (!atBottom.current && wheelEffort.current > 0) {
      wheelEffort.current = 0;
      setReady(false);
      drag.setValue(0);
      if (wheelResetTimer.current) clearTimeout(wheelResetTimer.current);
    }
    if (Platform.OS === "ios" && nativePull.current.active) {
      const { contentInset } = event.nativeEvent;
      const pull = nativePull.current;
      if (Math.abs(pull.viewport - layoutMeasurement.height) > 1 || Math.abs(pull.content - contentSize.height) > 1 || Math.abs(pull.inset - contentInset.bottom) > 1 || Math.abs(pull.topInset - contentInset.top) > 1) {
        pull.active = false;
        setReady(false);
        drag.setValue(0);
      } else {
        const bottom = Math.max(-contentInset.top, contentSize.height - layoutMeasurement.height + contentInset.bottom);
        const effort = Math.max(0, contentOffset.y - bottom);
        drag.setValue(Math.min(90, effort));
        setReady(effort >= 54);
      }
    }
    if (Platform.OS !== "ios" && contentOffset.y > max + 70) appendRef.current();
    const visible = [...latest.current.days]
      .reverse()
      .find(
        (day) => (positions.current[day] ?? Infinity) <= contentOffset.y + 60,
      );
    if (visible && visible !== latest.current.date) setDate(visible);
  };
  const resetWheel = () => {
    wheelEffort.current = 0;
    setReady(false);
    Animated.spring(drag, { toValue: 0, useNativeDriver: false }).start();
  };
  const scrollAttempt = (deltaY: number) => {
    if (
      !Number.isFinite(deltaY) ||
      !atBottom.current ||
      deltaY <= 0 ||
      busy.current
    ) {
      resetWheel();
      return;
    }
    if (wheelResetTimer.current) clearTimeout(wheelResetTimer.current);
    wheelResetTimer.current = setTimeout(resetWheel, 300);
    const now = Date.now();
    if (now - wheelAt.current > 250) wheelEffort.current = 0;
    wheelAt.current = now;
    wheelEffort.current += Math.min(50, deltaY);
    drag.setValue(Math.min(70, wheelEffort.current / 3));
    setReady(wheelEffort.current >= 140);
    if (wheelEffort.current > 220) appendRef.current();
  };
  const wheelProps =
    Platform.OS === "web"
      ? { onWheel: (event: { deltaY: number }) => scrollAttempt(event.deltaY) }
      : {};
  function send() {
    const value = draft.trim();
    if (!value || loading) return;
    repository.appendDailyCapture(date, value);
    if (Platform.OS !== "web") composerRef.current?.clear();
    setDraft("");
    setInputHeight(44);
    haptic();
  }
  const marked = new Set(
    notes.map(dailyNoteDate).filter((v): v is string => Boolean(v)),
  );
  return (
    <View style={s.root}>
      <DateHeader
        date={date}
        onSelect={select}
        colors={colors}
        marked={marked}
      />
      <ScrollView
        ref={scroll}
        testID="daily-scroll"
        onLayout={(e) => {
          viewportHeight.current = e.nativeEvent.layout.height;
          atBottom.current =
            contentHeight.current <=
            viewportHeight.current + offset.current + 8;
          requestCaretLayout(true);
        }}
        onContentSizeChange={(_, height) => {
          const changed = Math.abs(contentHeight.current - height) > 0.5;
          contentHeight.current = height;
          if (restoreOffset.current > 0) {
            scroll.current?.scrollTo({
              y: restoreOffset.current,
              animated: false,
            });
            if (restoreTimer.current) clearTimeout(restoreTimer.current);
            restoreTimer.current = setTimeout(() => {
              restoreOffset.current = 0;
            }, 200);
          }
          atBottom.current =
            height <= viewportHeight.current + offset.current + 8;
          if (changed) requestCaretLayout(true);
        }}
        onScroll={handleScroll}
        {...(Platform.OS === "ios" ? {
          alwaysBounceVertical: true,
          onScrollBeginDrag: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
            nativeDragging.current = true;
            manualCaretScroll.current = true;
            pendingCaretReveal.current = false;
            caretIntent.current += 1;
            const { layoutMeasurement, contentSize, contentInset } = event.nativeEvent;
            nativePull.current = { active: !Keyboard.isVisible(), viewport: layoutMeasurement.height, content: contentSize.height, inset: contentInset.bottom, topInset: contentInset.top };
            setReady(false);
            drag.setValue(0);
          },
          onScrollEndDrag: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
            nativeDragging.current = false;
            const pull = nativePull.current;
            const { contentOffset, layoutMeasurement, contentSize, contentInset } = event.nativeEvent;
            const unchanged = Math.abs(pull.viewport - layoutMeasurement.height) <= 1 && Math.abs(pull.content - contentSize.height) <= 1 && Math.abs(pull.inset - contentInset.bottom) <= 1 && Math.abs(pull.topInset - contentInset.top) <= 1;
            const bottom = Math.max(-contentInset.top, contentSize.height - layoutMeasurement.height + contentInset.bottom);
            const committed = pull.active && unchanged && contentOffset.y - bottom >= 54;
            pull.active = false;
            if (committed) appendRef.current();
            else { setReady(false); drag.setValue(0); }
          },
        } : {})}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={s.feed}
        {...wheelProps}
      >
        {days.map((day) => (
          <View
            key={day}
            testID={`daily-day-${day}`}
            onLayout={(e) => {
              positions.current[day] = e.nativeEvent.layout.y;
            }}
          >
            <Day
              date={day}
              note={notes.find((n) => dailyNoteDate(n) === day)}
              colors={colors}
              dark={dark}
              repository={repository}
              renderEditor={renderEditor}
              onOpen={onOpen}
              onScrollAttempt={scrollAttempt}
              onCaret={onCaret}
              visibleViewport={editorViewport?.date === day ? editorViewport.viewport : undefined}
              disabled={Boolean(loading)}
              task={session.taskDrafts[day] ?? ""}
              taskInput={session.taskInputs[day] ?? false}
              onTask={(value) =>
                setSession((old) => ({
                  ...old,
                  taskDrafts: { ...old.taskDrafts, [day]: value },
                }))
              }
              onTaskInput={(value) =>
                setSession((old) => ({
                  ...old,
                  taskInputs: { ...old.taskInputs, [day]: value },
                }))
              }
            />
          </View>
        ))}
        <View {...(Platform.OS === "ios" ? {} : pan.panHandlers)}>
          <Animated.View
            style={[
              s.boundary,
              { transform: [{ translateY: Animated.multiply(drag, -0.3) }] },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Показать предыдущий день"
              testID="previous-day"
              onPress={append}
              style={s.boundaryButton}
            >
              <Icon
                name="chevron-right"
                color={ready ? colors.text : colors.muted}
                size={19}
                rotate={-90}
              />
              <Text
                style={{
                  color: ready ? colors.text : colors.muted,
                  fontSize: 13,
                }}
              >
                {ready
                  ? "Отпустите, чтобы перейти"
                  : "Потяните вверх · " +
                    dayFormat.format(dateFromKey(addDays(days.at(-1)!, -1)))}
              </Text>
            </Pressable>
          </Animated.View>
        </View>
      </ScrollView>
      <View style={[s.composer, { backgroundColor: colors.background }]}>
        <IconButton
          name="paperclip"
          label="Вложение — скоро"
          testID="attach-placeholder"
          colors={colors}
          disabled
          style={{ backgroundColor: colors.tool, width: 44, height: 44 }}
        />
        <View
          style={[
            s.composerShell,
            {
              backgroundColor: colors.tool,
              borderColor: composerFocused ? colors.accent : colors.line,
            },
          ]}
        >
          <DraftInput
            key={Platform.OS === "web" ? "composer" : date}
            ref={composerRef}
            testID="daily-composer"
            onFocus={() => setComposerFocused(true)}
            onBlur={() => setComposerFocused(false)}
            accessibilityLabel="Быстрая заметка"
            placeholder="Добавить в Doompile…"
            placeholderTextColor={colors.muted}
            multiline
            numberOfLines={1}
            onContentSizeChange={(event) => {
              if (Platform.OS !== "web")
                setInputHeight(
                  Math.max(
                    44,
                    Math.min(140, event.nativeEvent.contentSize.height),
                  ),
                );
            }}
            value={draft}
            editable={!loading}
            onChangeText={setDraft}
            onKeyPress={(event) => {
              const native = event.nativeEvent as unknown as {
                key: string;
                metaKey?: boolean;
                ctrlKey?: boolean;
              };
              if (native.key === "Enter" && (native.metaKey || native.ctrlKey))
                send();
            }}
            style={[
              s.composerInput,
              { height: inputHeight },
              {
                color: colors.text,
                backgroundColor: "transparent",
              },
            ]}
          />
        </View>
        <IconButton
          name={draft.trim() ? "arrow-up" : "mic"}
          label={
            draft.trim() ? "Отправить заметку" : "Голосовое сообщение — скоро"
          }
          testID={draft.trim() ? "send-capture" : "voice-placeholder"}
          colors={colors}
          iconColor={colors.onLime}
          disabled={!draft.trim() || loading}
          onPress={send}
          style={{
            backgroundColor: colors.lime,
            width: 44,
            height: 44,
            opacity: 1,
          }}
        />
      </View>
    </View>
  );
}
const s = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
    width: "100%",
    maxWidth: 800,
    alignSelf: "center",
  },
  calendar: { paddingHorizontal: 20, paddingTop: 5 },
  calendarTitle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 7,
  },
  monthButton: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    gap: 10,
  },
  monthLabel: { fontSize: 16, fontWeight: "600" },
  today: { minHeight: 44, paddingLeft: 10, justifyContent: "center" },
  weekLabels: { flexDirection: "row" },
  weekLabel: {
    width: "14.2857%",
    textAlign: "center",
    fontSize: 11,
    lineHeight: 23,
  },
  calendarPanel: { overflow: "hidden", marginBottom: 12 },
  calendarLayer: { position: "absolute", top: 0, left: 0, right: 0 },
  weekRow: { flexDirection: "row" },
  dateCell: { width: "14.2857%", alignItems: "center", height: 42 },
  dateNumber: {
    width: 36,
    height: 34,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  dateDot: { width: 3, height: 3, borderRadius: 2, marginTop: 2 },
  monthGrid: { flexDirection: "row", flexWrap: "wrap" },
  monthArrows: {
    flexDirection: "row",
    justifyContent: "space-between",
    height: 38,
  },
  feed: { paddingHorizontal: 20, paddingBottom: 8 },
  day: { paddingBottom: 22, minHeight: 340 },
  dayHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 7,
  },
  dayLabel: { fontSize: 12, letterSpacing: 0.2 },
  sectionHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 46,
  },
  sectionTitle: { fontSize: 19, fontWeight: "700", letterSpacing: -0.25 },
  taskTools: { flexDirection: "row", alignItems: "center", gap: 3 },
  taskRow: {
    flexDirection: "row",
    gap: 12,
    minHeight: 39,
    alignItems: "center",
    paddingVertical: 5,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderWidth: 1.5,
    borderRadius: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  taskText: { flex: 1, fontSize: 16, lineHeight: 23 },
  emptyText: { fontSize: 15, lineHeight: 23, paddingVertical: 6 },
  sectionRule: { marginTop: 18, marginBottom: 15 },
  inboxTitle: { flexDirection: "row", alignItems: "center", gap: 9 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20 },
  capture: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 13,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  captureContent: { flex: 1, minWidth: 0 },
  captureTime: { fontSize: 12, marginTop: 4 },
  taskEntry: { flexDirection: "row", alignItems: "center" },
  taskField: {
    flex: 1,
    minHeight: 44,
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    fontSize: 16,
  },
  boundary: { minHeight: 112, alignItems: "center", justifyContent: "center" },
  boundaryButton: {
    minHeight: 68,
    alignItems: "center",
    gap: 8,
    justifyContent: "center",
  },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 14,
  },
  composerShell: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    maxHeight: 142,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 24,
    overflow: "hidden",
  },
  composerInput: {
    width: "100%",
    minHeight: 44,
    maxHeight: 140,
    borderWidth: 0,
    paddingHorizontal: 17,
    paddingTop: 11,
    paddingBottom: 10,
    fontSize: 16,
    lineHeight: 22,
  },
});
