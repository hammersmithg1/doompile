import {useWorkspaceView,screenTasks} from "./agent-screen";
import {planTasks} from "./library";
import {
  forwardRef,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AccessibilityInfo,
  Animated,
  Keyboard,
  Image,
  PanResponder,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type TextInputProps,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import type { EditorProps, EditorCaret, EditorViewport } from "./Workspace";
import type { Note } from "./model";
import { SwipeScrollView, useDismissSwipe } from "./SwipeActions";
import { InboxInset } from "./inbox-inset";
import { TaskActions } from "./PlanActions";
import { emptyUploads } from "./uploads";
import { CollapsingRows } from "./CollapsingRows";
import {
  addDays,
  dailyBodyDocument,
  dailyCaptures,
  dailyNoteDate,
  dailyNoteId,
  noteIsFavorite,
  type DailyCapture,
  dateFromKey,
  emptyDailyDocument,
  localDateKey,
} from "./daily";
import { DayActions, DayAgenda, MeetingSheet, OccurrenceSheet, Upcoming, WeekAgenda } from "./MeetingViews";
import { Action, Choice, controls, DraftInput, Sheet } from "./Controls";
import type { OpenSource } from "./library";
import { CaptureActions } from "./CaptureActions";
import { clearLocalDraft, draftMessage, PendingWrite, sendDraft, type DailySession, type DailySessionStore } from "./drafts";
import { ExpandedDraft } from "./ExpandedDraft";
import { DateStrip } from "./DateStrip";
import { horizontalIntent, useHorizontalDrag, type DragPoint } from "./horizontal";
import type { EditorMediaAction } from "./recording-types";
import { type AgendaIndex, type Event } from "./agenda";
import { TaskCheck, TaskSheet } from "./TaskProperties";
import { type Task, taskOrder } from "./library";
import { browserPhoto, type Photos } from "./photos";
import type { InboxCommand } from "./reminders";
import { cancelPhotoChoice, choosePhoto, pastedMacPhoto } from "./PhotoViews";
import type { NotesRepository } from "./repository";
import { desktopCanvas, desktopPanel, type AppColors } from "./theme";
import { Pressable, commandKey, DismissPopover, dismissArea, haptic, Icon, IconButton, Rule, useListAction, webA11y } from "./Ui";
import { hasTransport, RecordingMicrophone, VoiceRecordingHint } from "./RecordingControls";
import type { RecordingController, RecordingSnapshot } from "./recordings";
import { InboxMessage, type MessageAction } from "./InboxMessage";
import { fragmentText, resolveCapture } from "./trash";
import { assets, messageDelivery, type DeliveryContext } from "./delivery";

const composerMinHeight = 44;
const composerPadding = 1;
const composerSide = composerPadding + 44;
const composerLineHeight = 22;
const composerTop = 11;
const composerBottom = 10;
const composerInsets = composerTop + composerBottom;

// UIKit owns the draft while typing. Fabric can still measure its initial
// defaultValue and only emits contentSize when the input frame changes.
// Let the same text and insets size the column, without writing back into
// the active field or exposing a second copy to VoiceOver.
const ComposerInput = Platform.OS !== "ios" ? DraftInput : forwardRef<TextInput, TextInputProps>(
  function ComposerInput({ style, ...props }, ref) {
    const value = props.value ?? "";
    return (
      <View style={s.composerSlot}>
        <Text
          accessible={false}
          accessibilityElementsHidden
          pointerEvents="none"
          style={[style, { opacity: 0 }]}
        >
          {value.endsWith("\n") ? value + "\u200b" : value}
        </Text>
        <DraftInput ref={ref} {...props} style={[style, StyleSheet.absoluteFill]} />
      </View>
    );
  },
);

const idleAudio: RecordingSnapshot = {
  active: null,
  phase: "idle",
  error: null,
  uploads: emptyUploads,
  unassigned: [],
};

const weekDays = ["ПН", "ВТ", "СР", "ЧТ", "ПТ", "СБ", "ВС"];
const monthFormat = new Intl.DateTimeFormat("ru", {
  month: "long",
  year: "numeric",
});
const compactDate = new Intl.DateTimeFormat("ru", { day: "numeric", month: "long" });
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

const CalendarDays = memo(function CalendarDays({
  start,
  date,
  currentDate,
  month,
  expanded,
  markers,
  colors,
  onSelect,
}: {
  start: string;
  date: string;
  currentDate: string;
  month: string;
  expanded: boolean;
  markers: string;
  colors: AppColors;
  onSelect: (date: string) => void;
}) {
  return Array.from({ length: 42 }, (_, index) => {
    const day = addDays(start, index);
    const selected = date === day;
    const today = currentDate === day;
    const hidden = !expanded;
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
              backgroundColor: selected ? colors.lime : "transparent",
              borderColor: today && !selected ? colors.line : "transparent",
            },
          ]}
        >
          <Text
            style={{
              color: selected
                ? colors.onLime
                : day.slice(0, 7) !== month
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
              backgroundColor:
                markers[index] === "2"
                  ? colors.accent
                  : markers[index] === "1"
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
});

// The sidebar and the return-to-Inbox button can change the date's width
// without changing the window. Measure using the actual title font.
const titleChevron = 17;
const titleGap = 10;
const shortDate = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short" });
const weekdayName = new Intl.DateTimeFormat("ru", { weekday: "long" });

function DesktopDateButton({ date, expanded, toggle, colors, slim }: {
  slim: boolean;
  date: string;
  expanded: boolean;
  toggle: () => void;
  colors: AppColors;
}) {
  const selected = dateFromKey(date);
  const day = compactDate.format(selected);
  const full = `${day}, ${weekdayName.format(selected)}`;
  const [available, setAvailable] = useState(Infinity);
  const [fullWidth, setFullWidth] = useState(0);
  const [dayWidth, setDayWidth] = useState(0);
  const caption = !slim && fullWidth <= available ? full : dayWidth <= available ? day : shortDate.format(selected);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${full}. ${expanded ? "Свернуть" : "Развернуть"} календарь`}
        accessibilityState={{ expanded }}
        {...webA11y({ expanded })}
        testID="calendar-toggle"
        onLayout={({ nativeEvent: { layout } }) => setAvailable(layout.width - titleGap - titleChevron)}
        onPress={toggle}
        style={[s.desktopDateTitleButton, !slim && { maxWidth: 242, justifyContent: "flex-end" }]}
      >
        <Text numberOfLines={1} style={[s.desktopDateTitle, { color: colors.text }]}>
          {caption}
        </Text>
        <Icon name="chevron-right" size={titleChevron} color={colors.muted} rotate={expanded ? -90 : 90} />
      </Pressable>
      <View
        style={s.desktopDateMeasure}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        {...webA11y({ hidden: true })}
      >
        <Text style={s.desktopDateTitle} numberOfLines={1}
          onLayout={e => setFullWidth(e.nativeEvent.layout.width)}>{full}</Text>
        <Text style={s.desktopDateTitle} numberOfLines={1}
          onLayout={e => setDayWidth(e.nativeEvent.layout.width)}>{day}</Text>
      </View>
    </>
  );
}

function DateHeader({
  expanded, setExpanded,
  date,
  active,
  onSelect,
  colors,
  marked,
  showWeek,
  agenda,
  focusComposer,
  typing = false,
  desktop = false,
}: {
  expanded: boolean;
  setExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  date: string;
  active: boolean;
  onSelect: (day: string) => void;
  colors: AppColors;
  marked: Set<string>;
  showWeek: () => void;
  agenda: AgendaIndex;
  focusComposer?: () => void;
  typing?: boolean;
  desktop?: boolean;
}) {
  const { width, fontScale } = useWindowDimensions();
  const slim = width < 360 * fontScale;
  const [headerWidth, setHeaderWidth] = useState(0);
  const stripHeight = Math.round(48 * Math.max(1, Math.min(1.2, fontScale)));
  const compact = typing && !expanded;
  const composerButton = focusComposer && (
    <IconButton
      colors={colors}
      name="keyboard"
      label="К вводу в Инбоксе"
      testID="focus-composer"
      keepTextFocus
      onPress={focusComposer}
    />
  );
  const scheduleButton = (
    <IconButton
      colors={colors}
      name="list"
      label="Расписание на неделю"
      compact={desktop} testID="open-week"
      onPress={() => {
        setExpanded(false);
        Keyboard.dismiss();
        showWeek();
      }}
    />
  );
  // A swipe browses dates. Only explicit activation may reset the feed,
  // change its draft or select the day that will receive a message.
  const [center, setCenter] = useState(date);
  const [month, setMonth] = useState(date.slice(0, 7));
  const visibleMonth = expanded ? month : center.slice(0, 7);
  useEffect(() => {
    if (!active || visibleMonth === date.slice(0, 7)) return;
    agenda.browseCalendar?.(visibleMonth);
    return () => agenda.browseCalendar?.();
  }, [active, visibleMonth, date, agenda.browseCalendar]);
  const [resetStrip, setResetStrip] = useState(0);
  // DateStrip is memoized. Don't rebuild all 21 cells for each keystroke.
  const browse = useCallback((day: string) => {
    setCenter(day);
    setMonth(day.slice(0, 7));
  }, []);
  const height = useRef(new Animated.Value(0)).current;
  const [reduce, setReduce] = useState(false);
  const monthDrag = useRef(0);
  const monthOffset = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduce);
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => sub.remove();
  }, []);
  useLayoutEffect(() => {
    setCenter(date);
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
  const monthHandlers = useHorizontalDrag({
    enabled: active && expanded,
    canStart: () => true,
    move: (dx) => {
      monthDrag.current = dx;
      if (!reduce) monthOffset.setValue(Math.max(-48, Math.min(48, dx * 0.4)));
    },
    finish: (commit) => {
      const dx = monthDrag.current;
      monthDrag.current = 0;
      if (commit && Math.abs(dx) > 55) shiftMonth(dx < 0 ? 1 : -1);
      else if (reduce || !commit) monthOffset.setValue(0);
      else Animated.spring(monthOffset, { toValue: 0, useNativeDriver: false }).start();
    },
  });
  const first = weekStart(`${month}-01`);
  const switchDay = useCallback(
    (day: string) => {
      setCenter(day);
      setMonth(day.slice(0, 7));
      onSelect(day);
      if (desktop) setExpanded(false);
    },
    [onSelect, desktop],
  );
  const currentDate = localDateKey();
  const dots = (start: string, count: number) => {
    // Only the visible dates' three dot states can change on an inbox save.
    return Array.from({ length: count }, (_, i) => {
      const day = addDays(start, i);
      return agenda.on(day).length ? "2" : marked.has(day) ? "1" : "0";
    }).join("");
  };
  const monthGrid = (start: string) => {
    const markers = dots(start, 42);
    return (
      <CalendarDays
        {...{ start, date, currentDate, month, expanded, markers, colors }}
        onSelect={switchDay}
      />
    );
  };
  if (desktop) {
    return (
      <View
        style={[
          s.desktopCalendar,
          {
            backgroundColor: desktopCanvas(colors),
            borderBottomColor: colors.line,
          },
        ]}
      >
        <View style={s.desktopDateHeading} onLayout={e => setHeaderWidth(e.nativeEvent.layout.width)}>
          {headerWidth >= 548 && <Text style={{ color: colors.text, fontSize: 28, fontWeight: "700",
            letterSpacing: -.85 }} accessibilityRole="header">Daily Inbox</Text>}
          <View style={{ flex: 1, minWidth: 0, alignItems: "flex-end" }}>
            <DesktopDateButton
              slim={headerWidth < 548}
              date={date}
              expanded={expanded}
              toggle={() => setExpanded(value => !value)}
              colors={colors}
            />
          </View>
          <View style={s.desktopDayControls}>
            {scheduleButton}
            <IconButton
              colors={colors}
              name="chevron-right"
              compact label="Предыдущий день"
              testID="calendar-previous-day"
              onPress={() => { setExpanded(false); onSelect(addDays(date, -1)); }}
              style={{
                ...s.desktopCalendarArrow,
                transform: [{ rotate: "180deg" }],
              }}
            />
            <Pressable
              accessibilityRole="button"
              testID="calendar-today"
              onPress={() => {
                const today = localDateKey();
                browse(today);
                setExpanded(false);
                onSelect(today);
              }}
              style={[s.desktopToday, { backgroundColor: colors.surface, borderColor: colors.line }]}
            >
              <Text style={{ color: colors.text, fontSize: 13 }}>Сегодня</Text>
            </Pressable>
            <IconButton
              colors={colors}
              name="chevron-right"
              compact label="Следующий день"
              testID="calendar-next-day"
              onPress={() => { setExpanded(false); onSelect(addDays(date, 1)); }}
              style={s.desktopCalendarArrow}
            />
          </View>
        </View>
        <Animated.View
          testID="calendar-panel"
          pointerEvents={expanded ? "auto" : "none"}
          accessibilityElementsHidden={!expanded}
          importantForAccessibility={expanded ? "auto" : "no-hide-descendants"}
          {...webA11y({ hidden: !expanded })}
          style={[
            s.desktopCalendarPopover,
            {
              backgroundColor: colors.surface,
              borderColor: expanded ? colors.line : "transparent",
              borderWidth: expanded ? StyleSheet.hairlineWidth : 0,
              height: height.interpolate({
                inputRange: [0, 1],
                outputRange: [0, 342],
              }),
              opacity: height,
            },
          ]}
        >
          <View {...monthHandlers} style={Platform.OS === "web" && { touchAction: "pan-y" } as never}>
            <View style={s.desktopMonthHeading}>
              <IconButton
                colors={colors}
                name="chevron-right"
                label="Предыдущий месяц"
                testID="previous-month"
                disabled={!expanded}
                onPress={() => shiftMonth(-1)}
                style={{
                  ...s.desktopCalendarArrow,
                  transform: [{ rotate: "180deg" }],
                }}
              />
              <Text testID="calendar-month" style={[s.monthLabel, { color: colors.text }]}>
                {titleCase(monthFormat.format(dateFromKey(`${month}-01`)).replace(/\s*г\.$/, ""))}
              </Text>
              <IconButton
                colors={colors}
                name="chevron-right"
                label="Следующий месяц"
                testID="next-month"
                disabled={!expanded}
                onPress={() => shiftMonth(1)}
                style={s.desktopCalendarArrow}
              />
            </View>
            <View style={s.weekLabels}>
              {weekDays.map((day) => (
                <Text key={day} style={[s.weekLabel, { color: colors.muted }]}>
                  {day}
                </Text>
              ))}
            </View>
            <Animated.View
              testID="calendar-month-view"
              style={[s.monthGrid, { transform: [{ translateX: monthOffset }] }]}
            >
              {monthGrid(first)}
            </Animated.View>
          </View>
        </Animated.View>
      </View>
    );
  }
  return (
    <View style={[s.calendar, { backgroundColor: colors.background }]}>
      <View style={s.calendarTitle}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={expanded ? "Свернуть календарь" : "Развернуть календарь"}
          accessibilityState={{ expanded }}
          {...webA11y({ expanded })}
          testID="calendar-toggle"
          onPress={() => {
            if (typing) Keyboard.dismiss();
            setExpanded((v) => !v);
          }}
          style={[s.monthButton, slim && { gap: 5 }]}
        >
          <Text
            testID="calendar-month"
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.85}
            style={[s.monthLabel, { color: colors.text }]}
          >
            {compact && date !== localDateKey()
              ? compactDate.format(dateFromKey(date))
              : titleCase(
                  monthFormat
                    .format(dateFromKey(`${expanded ? month : (compact ? date : center).slice(0, 7)}-01`))
                    .replace(/\s*г\.$/, ""),
                )}
          </Text>
          <Icon name="chevron-right" color={colors.muted} size={17} rotate={expanded ? -90 : 90} />
        </Pressable>
        <View style={controls.row}>
          {!expanded && !compact && (date.slice(0, 7) !== center.slice(0, 7) ||
            date < addDays(center, -3) || date > addDays(center, 3)) && (
            <Pressable testID="calendar-current" accessibilityRole="button"
              accessibilityLabel={`Вернуться к выбранной дате, ${dayFormat.format(dateFromKey(date))}`}
              onPress={() => browse(date)}
              style={s.today}>
              <Text maxFontSizeMultiplier={1.2} style={{ color: colors.accent, fontSize: 13 }}>
                {date.slice(8, 10)}.{date.slice(5, 7)}
              </Text>
            </Pressable>
          )}
          {composerButton}
          {expanded && scheduleButton}
          <Pressable
            accessibilityRole="button"
            testID="calendar-today"
            onPress={() => {
              const today = localDateKey();
              // Even when today is already selected, cancel an unfinished swipe.
              setResetStrip(value => value + 1);
              browse(today);
              onSelect(today);
            }}
            style={s.today}
          >
            <Text style={{ color: colors.text, fontSize: 15 }}>Сегодня</Text>
          </Pressable>
        </View>
      </View>
      <Animated.View
        testID="calendar-panel"
        {...(Platform.OS === "web" && !expanded ? { dataSet: { weekStrip: compact ? "compact" : "full" } } : {})}
        style={[
          s.calendarPanel,
          compact && Platform.OS !== "web" && { display: "none" },
          {
            height: height.interpolate({
              inputRange: [0, 1],
              outputRange: [stripHeight, 317],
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
          <DateStrip date={date} center={center} onBrowse={browse} markers={dots(addDays(center, -10), 21)} colors={colors}
            height={stripHeight} enabled={active && !expanded && !compact} reset={resetStrip} reduce={reduce} onSelect={switchDay} />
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
          <View {...monthHandlers} style={Platform.OS === "web" && { touchAction: "pan-y" } as never}>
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
              {expanded && date.slice(0, 7) !== month && (
                <Pressable testID="calendar-current" accessibilityRole="button"
                  accessibilityLabel={`Вернуться к выбранной дате, ${dayFormat.format(dateFromKey(date))} ${date.slice(0, 4)}`}
                  onPress={() => browse(date)}
                  style={{ flexShrink: 1, minHeight: 44, justifyContent: "center" }}>
                  <Text maxFontSizeMultiplier={1.2} numberOfLines={1} style={{ color: colors.accent, fontSize: 13 }}>
                    Выбрано {date.slice(8, 10)}.{date.slice(5, 7)}.{date.slice(0, 4)}
                  </Text>
                </Pressable>
              )}
              <IconButton
                colors={colors}
                name="chevron-right"
                label="Следующий месяц"
                testID="next-month"
                disabled={!expanded}
                onPress={() => shiftMonth(1)}
              />
            </View>
            <View style={s.weekLabels}>
              {weekDays.map((day) => <Text key={day} style={[s.weekLabel, { color: colors.muted }]}>{day}</Text>)}
            </View>
            <Animated.View style={[s.monthGrid, { transform: [{ translateX: monthOffset }] }]}>
              {monthGrid(first)}
            </Animated.View>
          </View>
        </Animated.View>
      </Animated.View>
      <Rule colors={colors} />
    </View>
  );
}

// Don't flash an offline indicator on every short local write.
function InboxCount({ count, colors }: { count: number; colors: AppColors }) {
  return (
    <Text testID="inbox-count" style={{ color: colors.muted, fontVariant: ["tabular-nums"], fontSize: 13, flexShrink: 1 }}>
      {count}
    </Text>
  );
}

// The empty-state copy is the only part of the feed that depends on a
// message draft. Subscribe only while the current inbox is actually empty.
function InboxHint({ store, colors }: { store: DailySessionStore; colors: AppColors }) {
  const empty = () => {
    const { date, drafts, photoDrafts } = store.getSnapshot();
    return !drafts[date] && !photoDrafts[date];
  };
  const visible = useSyncExternalStore(store.subscribe, empty, empty);
  if (!visible) return null;
  return (
    <Text style={[s.emptyText, { color: colors.muted }]}>
      Напиши, добавь фото или запиши голосовое.
    </Text>
  );
}

type DayPlanProps = {
  date: string;
  note?: Note;
  colors: AppColors;
  repository: NotesRepository;
  onOpen: OpenSource;
  desktop: boolean;
  active: boolean;
  disabled: boolean;
  wide: boolean;
  tasks: Task[];
  onEditTask: (item: Task) => void;
  allTasks: Task[];
  agenda: AgendaIndex;
  onTasks: () => void;
  onMeeting: (date: string) => void;
  onEditEvent: (event: Event) => void;
  onDay: (date: string) => void;
  task: string;
  onTask: (value: string) => void;
  taskInput: boolean;
  onTaskInput: (value: boolean) => void;
  onSaveTask: (text: string) => Promise<string | undefined>;
};

function DayPlan({
  date, note, colors, repository, onOpen, task, onTask, taskInput, onTaskInput, onSaveTask, onEditTask,
  disabled, desktop, active, tasks, allTasks, agenda, onTasks, onMeeting, onEditEvent, onDay, wide,
}: DayPlanProps) {
  const taskField = useRef<TextInput>(null);
  useEffect(() => {
    if (!active) taskField.current?.blur();
  }, [active]);
  const interactionDisabled = disabled || !active;
  const events = agenda.on(date);
  const openEvent = (event: Event) => {
    if (event.calendar) return onEditEvent(event);
    const id = repository.openOccurrence(event);
    if (id) onOpen(id);
  };
  const [allVisible, setAllVisible] = useState(false);
  const [lastAdded, setLastAdded] = useState<string>();
  // Don't hide one remaining row behind a disclosure on an otherwise quiet day.
  const taskLimit = wide ? 6 : !events.length && tasks.length === 3 ? 3 : 2;
  const eventLimit = wide ? 3 : tasks.length ? 1 : 2;
  const unified = !desktop && !!(tasks.length || events.length || taskInput);
  // Keep the new row under the input without unfolding a long plan. Match
  // the saved ID so two tasks with identical titles remain independent.
  const preview = tasks.filter((item, index) => index < taskLimit ||
    (lastAdded && item.taskId === lastAdded && !item.checked));
  const collapsible = tasks.length > preview.length || (unified && events.length > eventLimit);
  const count = tasks.length + (unified ? events.length : 0);
  const { width, fontScale } = useWindowDimensions();
  const visibleTasks = allVisible ? tasks : preview;
  const [showOverdue, setShowOverdue] = useState(false);
  const overdue = date === localDateKey()
    ? allTasks.filter(t => t.date && t.date < date && !t.checked).sort(taskOrder)
    : [];
  const compactPlan = !wide && !unified && !tasks.length && !taskInput;
  const inlineActions = unified || (!wide && !events.length) ? (
    <DayActions colors={colors} date={date} disabled={interactionDisabled}
      quickTask={() => onTaskInput(!taskInput)} onCreate={() => onMeeting(date)} />
  ) : null;
  const inlineOverdue = unified && width >= 355 * fontScale && overdue.length > 0;
  const overdueButton = overdue.length > 0 && (
    <Pressable onPress={() => setShowOverdue(value => !value)} accessibilityRole="button"
      accessibilityLabel={"Просрочено · " + overdue.length}
      accessibilityState={{ expanded: showOverdue }} {...webA11y({ expanded: showOverdue })}
      disabled={interactionDisabled} testID="overdue-tasks"
      style={[controls.row, { minHeight: desktop ? 34 : 44, gap: 4, flexShrink: 1 },
        inlineOverdue && { minWidth: 44, justifyContent: "center" }]}>
      {inlineOverdue ? (
        <View style={[controls.row, { borderRadius: 12, paddingVertical: 3, paddingHorizontal: 6, backgroundColor: colors.urgent, gap: 4 }]}>
          <Icon name="circle-alert" color={colors.danger} size={15} />
          <Text style={{ color: colors.danger, fontSize: 13 }}>{overdue.length}</Text>
        </View>
      ) : (
        <>
          <Text numberOfLines={1} style={{ color: colors.danger, fontSize: 13, flexShrink: 1 }}>Просрочено · {overdue.length}</Text>
          <Icon name="chevron-right" color={colors.danger} size={14} rotate={showOverdue ? 90 : 0} />
        </>
      )}
    </Pressable>
  );
  const savingTask = useRef(false);
  async function addTask(text = task) {
    if (interactionDisabled || !text.trim() || savingTask.current) return;
    savingTask.current = true;
    try {
      const saved = await onSaveTask(text);
      if (saved) setLastAdded(saved);
    } finally {
      savingTask.current = false;
    }
  }
  const taskRow = (item: Task, late = false) => (
    <TaskActions
      key={item.key}
      task={item}
      colors={colors}
      disabled={interactionDisabled}
      open={() => {
        const id = repository.openTask(item);
        if (id) onOpen(id);
      }}
      edit={() => onEditTask(item)}
      update={(patch) => repository.patchTask(item, patch)}
    >
      {(control, canTap) => (
        <View style={[s.taskRow, wide && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line }]}>
          <TaskCheck
            task={item}
            colors={colors}
            disabled={interactionDisabled}
            onPress={() => {
              if (canTap()) repository.patchTask(item, { checked: !item.checked });
            }}
          />
          <Pressable
            {...control}
            accessibilityRole="button"
            disabled={interactionDisabled}
            accessibilityLabel={"Открыть задачу " + item.text}
            testID={"daily-task-" + item.key}
            style={({ pressed }) => [s.taskLink, { opacity: pressed ? 0.65 : 1 }]}
          >
            <Text
              numberOfLines={wide ? 3 : 2}
              style={[
                s.taskText,
                desktop && { fontSize: 14, lineHeight: 19 },
                {
                  color: item.checked ? colors.muted : colors.text,
                  textDecorationLine: item.checked ? "line-through" : "none",
                },
              ]}
            >
              {item.text}
              {late ? (
                <Text style={{ color: colors.muted, fontSize: 13 }}>
                  {" " + compactDate.format(dateFromKey(item.date!))}
                </Text>
              ) : !!item.source && (wide || allVisible || !item.date) && (!item.date || item.noteId !== note?.id) && (
                <Text style={{ color: colors.muted, fontSize: 13 }}>
                  {"\n" + (!item.date ? "Без даты · " : "") + item.source}
                </Text>
              )}
            </Text>
            {item.pinned && <Icon name="pin" color={colors.accent} size={16} />}
          </Pressable>
        </View>
      )}
    </TaskActions>
  );
  return (
    <View testID={"daily-plan-" + date}>
      {!compactPlan && (
        <View style={[s.sectionHeading, desktop && { minHeight: 38 }]}>
          {collapsible ? (
            <Pressable testID={(tasks.length ? "all-daily-tasks-" : "all-meetings-") + date} accessibilityRole="button"
              accessibilityLabel={unified ? (allVisible ? "Свернуть план" : "Весь план · " + count)
                : allVisible ? "Свернуть задачи" : "Все задачи · " + tasks.length}
              accessibilityState={{ expanded: allVisible }} {...webA11y({ expanded: allVisible })}
              style={({ pressed }) => [controls.row, { minHeight: desktop ? 36 : 44, flexShrink: 1, gap: 5, opacity: pressed ? .6 : 1 }]}
              onPress={() => { setLastAdded(undefined); setAllVisible(value => !value); }}>
              <Text style={[s.planTitle, { color: colors.text }]}>{unified ? "План" : "Задачи"}</Text>
              <Text style={{ color: colors.muted, fontSize: 13 }}>{count}</Text>
              <Icon name="chevron-right" color={colors.muted} size={15} rotate={allVisible ? -90 : 90} />
            </Pressable>
          ) : (
            <Text style={[s.planTitle, { color: colors.text }]}>
              {unified ? "План" : wide && date === localDateKey() ? "Мне на сегодня" : "Задачи"}
            </Text>
          )}
          {inlineOverdue && overdueButton}
          {inlineActions || <View style={s.taskTools}>
            {tasks.length > 0 && tasks.length <= taskLimit && (
              <Text style={{ color: colors.muted, fontSize: 13 }}>
                {tasks.filter(t => t.checked).length} из {tasks.length}
              </Text>
            )}
            <IconButton
              colors={colors} compact={desktop} name={taskInput ? "x" : "plus"}
              label={taskInput ? "Свернуть ввод задачи" : "Добавить задачу"}
              testID={`add-task-${date}`}
              disabled={interactionDisabled}
              onPress={() => onTaskInput(!taskInput)}
            />
          </View>}
        </View>
      )}
      {taskInput && (
        <View style={s.taskEntry}>
          <DraftInput
            ref={taskField}
            autoFocus={active}
            testID="daily-task-input"
            editable={!interactionDisabled}
            accessibilityLabel="Новая задача"
            placeholder="Что нужно сделать?"
            placeholderTextColor={colors.muted}
            value={task}
            onChangeText={onTask}
            onSubmitEditing={(e) => void addTask(e.nativeEvent.text)}
            style={[s.taskField, { color: colors.text, borderColor: colors.line }]}
          />
          <IconButton
            name="check"
            label="Сохранить задачу"
            testID="save-daily-task"
            disabled={interactionDisabled}
            colors={colors}
            onPress={() => void addTask()}
          />
        </View>
      )}
      {visibleTasks.map((task) => taskRow(task))}
      {overdue.length > 0 && (
        <View>
          {!inlineOverdue && overdueButton}
          {showOverdue && <View testID="overdue-list">
            {overdue.slice(0, 3).map((task) => taskRow(task, true))}
            <Choice colors={colors} label="Все просроченные" onPress={onTasks} />
          </View>}
        </View>
      )}
      {wide && !tasks.length && !taskInput && (
        <Pressable
          onPress={() => onTaskInput(true)}
          disabled={interactionDisabled}
          accessibilityRole="button"
        >
          <Text style={[s.emptyText, { color: colors.muted }]}>
            {date === localDateKey() ? "Что важно сделать сегодня?" : "Что важно сделать в этот день?"}
          </Text>
        </Pressable>
      )}
      {wide && <View style={{ marginVertical: 8 }}><Rule colors={colors} /></View>}
      {(!inlineActions || (unified && events.length > 0)) && <DayAgenda
        date={date}
        inPlan={unified}
        quickTask={compactPlan ? () => onTaskInput(true) : undefined}
        colors={colors}
        events={events}
        disabled={interactionDisabled}
        onOpen={openEvent}
        onEdit={onEditEvent}
        onCreate={() => onMeeting(date)}
        showEmpty={wide}
        limit={unified && allVisible ? events.length : eventLimit}
      />}
      {wide && (
        <Upcoming index={agenda} date={date} colors={colors} onOpen={openEvent} onEdit={onEditEvent} onDay={onDay} />
      )}
    </View>
  );
}

function Day({
  date, note, colors, dark, repository, renderEditor, onOpen, onScrollAttempt, onCaret, visibleViewport,
  disabled, desktop = false, active = true, previous = false, delivery, hintStore, recordings, recordingState,
  allNotes = [], photos, onCapture, plan, reveal,
}: {
  plan?: DayPlanProps;
  reveal: (id: string, view: View | null) => void;
  photos: Photos;
  onCapture: (day: string, capture: DailyCapture, deleting: boolean, target?: Note, point?: DragPoint) => void;
  date: string;
  note?: Note;
  colors: AppColors;
  dark: boolean;
  repository: NotesRepository;
  renderEditor: (props: EditorProps) => ReactNode;
  onOpen: OpenSource;
  onScrollAttempt: (deltaY: number) => void;
  onCaret: (date: string, anchor: View, caret: EditorCaret) => void;
  visibleViewport?: EditorViewport;
  disabled: boolean;
  desktop?: boolean;
  active?: boolean;
  previous?: boolean;
  delivery?: DeliveryContext;
  hintStore?: DailySessionStore;
  recordings?: RecordingController | null;
  recordingState?: RecordingSnapshot;
  allNotes?: Note[];
}) {
  const bodyAnchor = useRef<View>(null);
  const interactionDisabled = disabled || !active;
  const [messageLimit, setMessageLimit] = useState(30);
  const [longBody, setLongBody] = useState(false);
  const [showBody, setShowBody] = useState(false);
  // Three ordinary paragraphs fit here, with a soft edge for rich content.
  const previewHeight = longBody && !showBody ? 112 : undefined;
  const wide = !plan;
  // The placeholder is an editor creation option. Keep the same instance and
  // selection when resizing a desktop window through the split or phone layout.
  const bodyPlaceholder = useRef(desktop ? "Мысли и итоги дня…" : "Заметка дня…").current;
  const emptyPlan = plan && !plan.taskInput && !plan.tasks.length && !plan.agenda.on(date).length;
  const trash = repository.getSnapshot().trash;
  const captures = useMemo(() => {
    const hidden = new Set(trash.map((note) => note.id));
    return dailyCaptures(note).filter((item) => !item.noteId || !hidden.has(item.noteId));
  }, [note, trash]);
  const targets = useMemo(() => new Map(allNotes.map((n) => [n.id, n])), [allNotes]);
  const visibleMessages = useMemo(
    () => captures.slice(-messageLimit).reverse().map((capture) => {
      const { node, ...item } = capture;
      const target = item.noteId ? targets.get(item.noteId) : undefined;
      const fragment = target && resolveCapture(capture, date, target).fragment;
      return {
        ...item,
        target,
        revision: JSON.stringify([date, node, target?.id, target?.updatedAt, target?.revision]),
        files: assets(fragment ?? target?.content ?? node),
        text: target
          ? target.title.trim() || (item.kind === "meeting" ? "Встреча" : "Без названия")
          : item.text,
        favorite: !!target && noteIsFavorite(target),
        caption: fragment?.type === "photo" ? fragment.attrs?.caption : item.photoId ? node.attrs?.caption : undefined,
        missing: Boolean(item.noteId && !target),
        fragment: fragment && fragmentText(fragment),
        fragmentImage: fragment?.type === "photo" ? fragment.attrs?.photoId : undefined,
      };
    }),
    [captures, date, messageLimit, targets],
  );
  useEffect(() => {
    if (active && delivery)
      void delivery.checks.check(visibleMessages.flatMap(message => message.files), delivery);
  }, [active, delivery, visibleMessages]);
  const seek = useListAction((id: string, milliseconds: number) => {
    if (!interactionDisabled) void recordings?.seek(id, milliseconds);
  });
  const openCapture = useListAction((id: string, action: MessageAction, revision: string, point?: DragPoint) => {
    const capture = captures.find((item) => item.id === id);
    const row = visibleMessages.find((message) => message.id === id);
    if (!capture || !row || row.revision !== revision || interactionDisabled) return;
    if (action === "open" && capture.kind === "audio" && capture.audioId && recordings) {
      const playback = recordingState?.playback;
      if (playback?.id === capture.audioId && playback.status === "playing") void recordings.pause();
      else void recordings.play(capture.audioId);
      return;
    }
    if (action === "open" && capture.noteId) return onOpen(capture.noteId, { captureId: id });
    if (action === "pin" && capture.noteId) {
      const note = targets.get(capture.noteId);
      if (note) repository.updateNoteMetadata(note.id, { favorite: !noteIsFavorite(note) });
      return;
    }
    if (action === "task" && repository.captureToTask(date, id, capture.node)) return;
    if (action === "note") {
      const target = repository.promoteCapture(date, id, capture.node);
      if (target) return onOpen(target, { captureId: id });
    }
    Keyboard.dismiss();
    onCapture(date, capture, action === "delete", row.target, point);
  });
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
  const openNoteAction = (
    <IconButton
      colors={colors}
      compact={desktop}
      name="arrow-up-right"
      label="Открыть заметку дня"
      testID={`daily-open-note-${date}`}
      disabled={interactionDisabled}
      onPress={() => onOpen(repository.ensureDaily(date))}
    />
  );
  return (
    <View style={[s.day, desktop && s.desktopDay]}>
      {previous && (
        <View style={s.dayHeading}>
          <View style={[s.dayRule, { backgroundColor: colors.line }]} />
          <Text testID="daily-date" accessibilityRole="header" style={[s.dayLabel, { color: colors.text }]}>
            {titleCase(dayFormat.format(dateFromKey(date)))}
          </Text>
          <View style={[s.dayRule, { backgroundColor: colors.line }]} />
        </View>
      )}
      {plan && <DayPlan {...plan} />}
      <View>
        {plan && !emptyPlan && (
          <View style={{ marginTop: desktop ? 6 : 3 }}><Rule colors={colors} /></View>
        )}
        {wide && (
          <View style={[s.sectionHeading, { minHeight: 32 }]}>
            <Text style={[s.sectionTitle, s.planTitle, { color: colors.text }]}>Заметка дня</Text>
            {openNoteAction}
          </View>
        )}
        <View style={!wide && s.inlineNote}>
          {!wide && openNoteAction}
          <View style={[!wide && { flex: 1, minWidth: 0 }, previewHeight !== undefined && { maxHeight: previewHeight, overflow: "hidden" }]}>
          <View ref={bodyAnchor} collapsable={false} style={{ flexShrink: 0 }}
            onLayout={e => setLongBody(e.nativeEvent.layout.height > (desktop ? 165 : 128))}>
            {renderEditor({
              note: bodyNote,
              dark,
              autoFocus: false,
              active,
              embedded: true,
              previewHeight,
              readOnly: disabled,
              onScrollAttempt,
              visibleViewport,
              onCaretChange: (caret) => {
                if (caret.focused) setShowBody(true);
                if (bodyAnchor.current) onCaret(date, bodyAnchor.current, caret);
              },
              placeholder: bodyPlaceholder,
              onChange: (content) => repository.updateDailyBody(date, content),
            })}
          </View>
          </View>
        </View>
        {longBody && (
          <Pressable accessibilityRole="button" testID={"daily-body-toggle-" + date}
            accessibilityState={{ expanded: showBody }} {...webA11y({ expanded: showBody })}
            onPress={() => { Keyboard.dismiss(); setShowBody(value => !value); }}
            style={({ pressed }) => [controls.row, { minHeight: desktop ? 30 : 44, gap: 5, opacity: pressed ? .6 : 1 }]}>
            <Icon name="chevron-right" color={colors.accent} size={14} rotate={showBody ? -90 : 90} />
            <Text style={{ color: colors.accent, fontSize: 14 }}>{showBody ? "Свернуть" : "Заметка целиком"}</Text>
          </Pressable>
        )}
        <View style={wide && s.sectionRule}>
          <Rule colors={colors} />
        </View>
        {(captures.length > 0 || !previous || emptyPlan) && (
          <View style={[s.sectionHeading, !emptyPlan && { minHeight: desktop ? 44 : 33 }]}>
            <View style={[controls.row, { gap: 7 }]}>
              <Text accessibilityRole="header" style={[s.planTitle, { color: colors.text }]}>
                {desktop ? (date === localDateKey() ? "Сегодня" : "Записи") : "Инбокс"}
              </Text>
              {captures.length > 0 && <InboxCount count={captures.length} colors={colors} />}
            </View>
            {emptyPlan && (
              <DayActions colors={colors} date={date} disabled={interactionDisabled}
                quickTask={() => plan?.onTaskInput(true)} onCreate={() => plan?.onMeeting(date)} />
            )}
          </View>
        )}
        {!captures.length && !previous && hintStore && (
          <InboxHint store={hintStore} colors={colors} />
        )}
        <CollapsingRows>{visibleMessages.map(({ target, files, ...item }) => {
          const playback =
            item.audioId && item.audioId === recordingState?.playback?.id
              ? recordingState.playback
              : null;
          return (
            <InboxMessage
              key={item.id}
              {...item}
              detail={target?.preview}
              delivery={item.missing || !note ? "failed" :
                messageDelivery(repository, note, item.id, delivery, files, target, item.fragment !== undefined)}
              deviceIcon={delivery ? undefined : desktop ? "monitor" : "smartphone"}
              act={openCapture}
              seek={seek}
              {...{ reveal, colors, active, photos, interactionDisabled }}
              playing={playback?.status === "playing"}
              position={playback?.status !== "stopped" ? playback?.positionMs : undefined}
              recording={item.kind === "audio" && Boolean(recordingState?.active)}
            />
          );
        })}</CollapsingRows>
        {captures.length > messageLimit && (
          <Choice colors={colors} label="Показать ещё" onPress={() => setMessageLimit((n) => n + 30)} />
        )}
      </View>
    </View>
  );
}

type DailyInboxProps = {
  underlayHeader?: ReactNode;
  delivery?: DeliveryContext;
  onRetry?: () => void;
  onDeleted: (id: string) => void;
  notes: Note[];
  onTasks: () => void;
  onOpenDraft: (id: string) => void;
  onExpandedChange: (expanded: boolean) => void;
  command: InboxCommand | null;
  handled: (value: null) => void;
  agenda: AgendaIndex;
  photos: Photos;
  tasks: Task[];
  repository: NotesRepository;
  renderEditor: (props: EditorProps) => ReactNode;
  renderDraft: (props: EditorProps) => ReactNode;
  colors: AppColors;
  dark: boolean;
  onOpen: OpenSource;
  loading?: boolean;
  store: DailySessionStore;
  desktop?: boolean;
  active?: boolean;
  recordings?: RecordingController | null;
  recordingState?: RecordingSnapshot;
};
export function DailyInbox(props: DailyInboxProps) {
  const {
    notes,
    tasks,
    agenda,
    photos,
    onTasks,
    command,
    handled,
    repository,
    renderEditor,
    colors,
    dark,
    onOpen,
    loading,
    store,
    desktop = false,
    active = true,
    recordings = null,
    recordingState = idleAudio,
  } = props;
  const session = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const setSession = store.update;
  const { date, days } = session;
  useDismissSwipe(date);
  const draft = session.drafts[date] ?? "";
  const structured = session.documents?.[date];
  const photo = session.photoDrafts[date] || "";
  const [expandedDay, setExpandedDay] = useState<string>();
  const [calendarRequest, setCalendarRequest] = useState(0);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const dismiss = useContext(DismissPopover);
  useLayoutEffect(() => {
    if (!active && desktop) setCalendarOpen(false);
    if (!dismiss || !active || !desktop || !calendarOpen) return;
    dismiss.current = () => setCalendarOpen(false);
    return () => { dismiss.current = undefined; };
  }, [active, desktop, calendarOpen, dismiss]);
  const expanded = active && expandedDay === date;
  const { onExpandedChange } = props;
  useLayoutEffect(() => {
    if (!expanded) return;
    onExpandedChange(true);
    return () => onExpandedChange(false);
  }, [expanded, onExpandedChange]);
  const [discarded, setDiscarded] = useState<{
    date: string;
    text: string;
    photo: string;
    document: typeof structured;
  }>();
  useEffect(() => {
    if (!discarded) return;
    if (date !== discarded.date || draft || structured || photo) { setDiscarded(undefined); return; }
    const timer = setTimeout(() => setDiscarded(undefined), 15000);
    return () => clearTimeout(timer);
  }, [discarded, date, draft, structured, photo]);
  useEffect(() => {
    if (!active || command || date !== expandedDay) setExpandedDay(undefined);
  }, [active, command, date, expandedDay]);
  const [options, setOptions] = useState(false);
  const [week, setWeek] = useState(false);
  useWorkspaceView(
    "daily",
    () => {
      const today = localDateKey();
      const id = notes.find((n) => dailyNoteDate(n) === date)?.id;
      return {
        page: week || calendarOpen ? "calendar" : "daily",
        date,
        today,
        tasks: screenTasks(planTasks(tasks, date, id, today)),
        meetings: agenda
          .on(date)
          .slice(0, 120)
          .map((e) => e.note.id),
      };
    },
    active,
  );
  const [meetingDay, setMeetingDay] = useState<string | null>(null);
  const [editingTask, setEditingTask] = useState<Task>();
  const [editingEvent, setEditingEvent] = useState<Event>();
  const [capture, setCapture] = useState<{ day: string; item: DailyCapture; deleting: boolean; target?: Note; point?: DragPoint } | null>(
    null,
  );
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  const [inputHeight, setInputHeight] = useState(composerMinHeight);
  useEffect(() => {
    if (!receipt) return;
    const timeout = setTimeout(() => setReceipt(""), 1850);
    return () => clearTimeout(timeout);
  }, [receipt]);
  useEffect(() => {
    if (!active) {
      setOptions(false);
      setCapture(null);
      setWeek(false);
      setMeetingDay(null);
      setReceipt("");
    }
  }, [active]);
  const [tip, setTip] = useState(false);
  const recordingError = recordingState.startError || recordingState.error || recordingState.recoveryError;
  useEffect(() => {
    if (!tip) return;
    if (recordingError) {
      setTip(false);
      return;
    }
    const timeout = setTimeout(() => setTip(false), 4500);
    return () => clearTimeout(timeout);
  }, [tip, recordingError]);
  const transport = hasTransport(recordingState);
  const requestedComposer = useRef<string | null>(null);
  const holding = !!recordingState.held && recordingState.phase !== "idle";
  const [composerFocused, setComposerFocused] = useState(false);
  const [bodyFocused, setBodyFocused] = useState(false);
  const [returningToInbox, setReturningToInbox] = useState<string | null>(null);
  const pendingIOSFocus = useRef<TextInput | null>(null);
  const transferringFocus = returningToInbox === date && active && !composerFocused && !transport && !structured;
  const adjustInset = useContext(InboxInset);
  const docked = active && !desktop && !transport && !expanded && !bodyFocused;
  useLayoutEffect(() => {
    if (!docked || !adjustInset) return;
    adjustInset(true);
    return () => adjustInset(false);
  }, [docked, adjustInset]);
  const holdKeyboardDuringSwipe = Platform.OS === "ios" && composerFocused;
  const [availableHeight, setAvailableHeight] = useState(0);
  const inboxFrame = useRef<View>(null);
  useLayoutEffect(() => {
    if (Platform.OS !== "web" || !active || expanded || !inboxFrame.current) return;
    // The browser can shrink the visible area and pan it in the same frame.
    // Read the new pane height directly. RN Web's deferred measurement can
    // arrive after a later focus/resize and leave the week in the wrong mode.
    const node = inboxFrame.current as unknown as HTMLElement;
    const measure = () => {
      const height = Math.round(node.getBoundingClientRect().height);
      if (height > 0) setAvailableHeight(height);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    // WebKit can postpone rendering frames, including ResizeObserver, while
    // the keyboard animates. Read after the host adjusts the visual viewport.
    const viewport = window.visualViewport;
    let pending = false;
    const resize = () => {
      if (pending) return;
      pending = true;
      queueMicrotask(() => {
        if (pending) measure();
        pending = false;
      });
    };
    window.addEventListener("resize", resize);
    viewport?.addEventListener("resize", resize);
    return () => {
      pending = false;
      observer.disconnect();
      viewport?.removeEventListener("resize", resize);
      window.removeEventListener("resize", resize);
    };
  }, [active, expanded]);
  const shortViewport = availableHeight > 0 && availableHeight < 490;
  const [composerWidth, setComposerWidth] = useState(0);
  const [feedWidth, setFeedWidth] = useState(0);
  const [feedHeight, setFeedHeight] = useState(0);
  const composerRef = useRef<TextInput>(null);
  const isActive = useRef(active);
  isActive.current = active;
  const { width: viewportWidth } = useWindowDimensions();
  const longDraft = !!structured || draft.length > 90 || draft.includes("\n");
  // Keep the text column and the send button in place when a long caption
  // gets a second action. The side controls share the existing height.
  const stacked = !structured && !desktop && viewportWidth < 430 && longDraft;
  // In a browser, pressing a feed action blurs the field before the click.
  // Expanding the week on blur would move that action out from under the pointer.
  const compactCalendar = !desktop && shortViewport &&
    (Platform.OS === "web" || composerFocused || bodyFocused || transferringFocus);
  // Keep the first inbox row in reach above the keyboard. Grow further when
  // we have the space, including on a phone with an external keyboard.
  const fiveLines = 5 * composerLineHeight + composerInsets;
  const composerLimit = desktop || !availableHeight ? 180 : compactCalendar
    ? Math.max(Math.min(fiveLines, Math.floor(availableHeight * .42)), Math.min(196, availableHeight - 266))
    : Math.max(132, Math.min(242, Math.round(availableHeight * .35)));
  const hintStore = compactCalendar || holding || transport ? undefined : store;
  useLayoutEffect(() => {
    if (Platform.OS !== "web" || !active || (bodyFocused && !desktop)) return;
    const input = composerRef.current as unknown as HTMLTextAreaElement | null;
    if (!input) return;
    // A one-line draft already fits. Switching to auto and back would force
    // the browser to lay out the field twice on each keystroke.
    if (input.style.height === `${composerMinHeight}px` && input.scrollHeight <= input.clientHeight) return;
    const previousScroll = input.scrollTop;
    const caretAtEnd = document.activeElement === input && input.selectionEnd === draft.length;
    // Measuring auto height also shrinks after deletion; scrollHeight on a
    // fixed-height textarea can only grow. Keep the active caret in view.
    input.style.height = "auto";
    // A textarea scrolls its padding with the text. Keep the vertical
    // insets outside that scroll area and show a whole number of lines.
    const naturalHeight = input.scrollHeight + composerInsets;
    const lines = Math.floor((composerLimit - composerInsets) / composerLineHeight);
    const height = Math.max(composerMinHeight, Math.min(lines * composerLineHeight + composerInsets, naturalHeight));
    input.style.height = `${height}px`;
    if (naturalHeight > height) input.scrollTop = caretAtEnd ? naturalHeight : previousScroll;
    setInputHeight(height);
  }, [draft, viewportWidth, composerWidth, composerLimit, active, transport, photo, expandedDay, structured, bodyFocused, desktop]);
  const setDate = (value: string) => setSession((old) => ({ ...old, date: value }));
  const setDraft = (value: string) => {
    if (!value) setInputHeight(composerMinHeight);
    setSession((old) => ({ ...old, drafts: { ...old.drafts, [date]: value } }));
  };
  const scroll = useRef<ScrollView>(null);
  const viewportHeight = useRef(0);
  const contentHeight = useRef(0);
  const positions = useRef<Record<string, number>>({});
  const offset = useRef(session.scrollOffset);
  const restoreOffset = useRef(session.scrollOffset);
  const draftAnchor = useRef<{ day: string; within: number } | null>(null);
  const restoreTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const atBottom = useRef(false);
  const [reduce, setReduce] = useState(false);
  const busy = useRef(false);
  const pendingDay = useRef<string | null>(null);
  const revealDayFrame = useRef<number | null>(null);
  const cancelRevealDay = useCallback(() => {
    pendingDay.current = null;
    busy.current = false;
    if (revealDayFrame.current != null) cancelAnimationFrame(revealDayFrame.current);
    revealDayFrame.current = null;
  }, []);
  // RN Web measures children asynchronously. Wait for the new day itself,
  // not a guessed delay that can expire before its embedded editor mounts.
  const layoutDay = useListAction((day: string, top: number) => {
    positions.current[day] = top;
    const anchor = draftAnchor.current;
    if (anchor?.day === day && day === date && !expandedDay && isActive.current) {
      // The feed remounts after the full draft. Preceding embedded editors
      // can grow again after their first layout, especially on cold startup.
      const y = Math.max(0, top + anchor.within);
      if (restoreOffset.current > 0) restoreOffset.current = y;
      offset.current = y;
      scroll.current?.scrollTo({ y, animated: false });
    }
    if (pendingDay.current !== day || top <= 0 || !isActive.current) return;
    if (revealDayFrame.current != null) cancelAnimationFrame(revealDayFrame.current);
    revealDayFrame.current = requestAnimationFrame(() => {
      revealDayFrame.current = null;
      if (pendingDay.current !== day || !isActive.current) return;
      scroll.current?.scrollTo({ y: Math.max(0, top - 12), animated: !reduce });
      busy.current = false;
    });
  });
  useEffect(() => cancelRevealDay, [cancelRevealDay]);
  const latest = useRef({ days, date, draft });
  latest.current = { days, date, draft };
  const nativePull = useRef<{
    active: boolean;
    viewport: number;
    content: number;
    inset: number;
    topInset: number;
  }>({ active: false, viewport: 0, content: 0, inset: 0, topInset: 0 });
  const activeCaret = useRef<{ date: string; anchor: View; caret: EditorCaret } | null>(null);
  const [editorViewport, setEditorViewport] = useState<{ date: string; viewport: EditorViewport } | null>(
    null,
  );
  const caretFrame = useRef<number | null>(null);
  const pendingCaretReveal = useRef(false);
  const caretIntent = useRef(0);
  const manualCaretScroll = useRef(false);
  const nativeDragging = useRef(false);
  const composerDrag = useRef<{
    x: number;
    y: number;
    offset: number;
    axis?: ReturnType<typeof horizontalIntent>;
  } | null>(null);
  const requestCaretLayoutRef = useRef<(reveal: boolean) => void>(() => {});
  const requestCaretLayout = useCallback((reveal: boolean) => {
    if (!isActive.current || !activeCaret.current) return;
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
      const current = () =>
        isActive.current &&
        activeCaret.current === active &&
        active.caret.focused &&
        latest.current.days.includes(active.date);
      active.anchor.measureInWindow((_x, bodyY, _width, bodyHeight) => {
        feed.measureInWindow((_feedX: number, feedY: number, _feedWidth: number, feedHeight: number) => {
          if (!current() || feedHeight <= 0) return;
          const top = Math.max(0, feedY - bodyY);
          const bottom = Math.min(bodyHeight, feedY + feedHeight - bodyY);
          if (bottom > top) {
            const viewport = { top: Math.round(top * 2) / 2, height: Math.round((bottom - top) * 2) / 2 };
            setEditorViewport((old) =>
              old?.date === active.date &&
              Math.abs(old.viewport.top - viewport.top) < 0.5 &&
              Math.abs(old.viewport.height - viewport.height) < 0.5
                ? old
                : { date: active.date, viewport },
            );
          }
          if (!pendingCaretReveal.current || manualCaretScroll.current || nativeDragging.current) return;
          const caret = active.caret;
          // A command menu owns focus while open. Reveal its active row;
          // the native viewport hint then constrains the whole popover.
          const targetTop = bodyY + (caret.menuTop ?? caret.top);
          const targetBottom = bodyY + (caret.menuBottom ?? caret.bottom);
          const margin = Math.min(10, feedHeight / 8);
          let delta = 0;
          if (targetBottom > feedY + feedHeight)
            delta = targetBottom - (feedY + feedHeight - margin);
          else if (targetTop < feedY) delta = targetTop - (feedY + margin);
          // Keep the insertion point in view even if the preferred menu
          // height exceeds the whole feed (landscape or split screen).
          const min = bodyY + caret.bottom - feedY - feedHeight + margin;
          const max = bodyY + caret.top - feedY - margin;
          if (min <= max) delta = Math.min(max, Math.max(min, delta));
          const next = Math.max(
            0,
            Math.min(Math.max(0, contentHeight.current - feedHeight), offset.current + delta),
          );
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
  const onCaret = useCallback(
    (day: string, anchor: View, caret: EditorCaret) => {
      if (
        !isActive.current ||
        !latest.current.days.includes(day) ||
        !Number.isFinite(caret.top) ||
        !Number.isFinite(caret.bottom)
      )
        return;
      if (!caret.focused) {
        if (activeCaret.current?.anchor === anchor) {
          activeCaret.current = null;
          pendingCaretReveal.current = false;
          setBodyFocused(false);
          setEditorViewport(null);
        }
        return;
      }
      if (
        caret.reveal === false &&
        (activeCaret.current?.anchor !== anchor || activeCaret.current.date !== day)
      )
        return;
      if (activeCaret.current?.anchor === anchor && activeCaret.current.date === day)
        activeCaret.current.caret = caret;
      else activeCaret.current = { date: day, anchor, caret };
      setBodyFocused(true);
      if (caret.reveal !== false && !nativeDragging.current) manualCaretScroll.current = false;
      requestCaretLayout(caret.reveal !== false);
    },
    [requestCaretLayout],
  );
  useEffect(() => {
    const keyboard = Platform.OS === "ios"
      ? Keyboard.addListener("keyboardDidShow", () => requestCaretLayout(true))
      : null;
    return () => {
      keyboard?.remove();
      if (caretFrame.current !== null) cancelAnimationFrame(caretFrame.current);
      activeCaret.current = null;
      pendingCaretReveal.current = false;
    };
  }, [requestCaretLayout]);
  const wheelEffort = useRef(0);
  const wheelAt = useRef(0);
  const wheelResetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const drag = useRef(new Animated.Value(0)).current;
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (active) return;
    cancelRevealDay();
    // Only resign this page's input; a newer page may already own the keyboard.
    composerRef.current?.blur();
    setComposerFocused(false);
    if (caretFrame.current !== null) cancelAnimationFrame(caretFrame.current);
    caretFrame.current = null;
    activeCaret.current = null;
    pendingCaretReveal.current = false;
    caretIntent.current += 1;
    manualCaretScroll.current = false;
    nativeDragging.current = false;
    nativePull.current.active = false;
    wheelEffort.current = 0;
    if (wheelResetTimer.current) clearTimeout(wheelResetTimer.current);
    drag.stopAnimation();
    drag.setValue(0);
    setReady(false);
    setBodyFocused(false);
    setEditorViewport(null);
  }, [active, drag]);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduce);
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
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
  const select = useCallback(
    (day: string) => {
      if (!isActive.current) return;
      requestedComposer.current = null;
      activeCaret.current = null;
      pendingCaretReveal.current = false;
      manualCaretScroll.current = false;
      nativeDragging.current = false;
      setBodyFocused(false);
      setEditorViewport(null);
      nativePull.current.active = false;
      setReady(false);
      drag.setValue(0);
      draftAnchor.current = null;
      restoreOffset.current = 0;
      offset.current = 0;
      // An external day link already updates the session before navigation.
      // Reset the viewport, but don't publish the same selection twice.
      setSession((old) => old.date === day && old.days.length === 1 && old.days[0] === day && old.scrollOffset === 0
        ? old : { ...old, date: day, days: [day], scrollOffset: 0 });
      cancelRevealDay();
      positions.current = {};
      scroll.current?.scrollTo({ y: 0, animated: false });
    },
    [drag, setSession],
  );
  const append = useCallback(() => {
    if (busy.current || !isActive.current) return;
    activeCaret.current = null;
    pendingCaretReveal.current = false;
    manualCaretScroll.current = false;
    nativeDragging.current = false;
    setBodyFocused(false);
    setEditorViewport(null);
    nativePull.current.active = false;
    busy.current = true;
    draftAnchor.current = null;
    haptic();
    const previous = addDays(latest.current.days.at(-1)!, -1);
    pendingDay.current = previous;
    setSession((old) => ({
      ...old,
      days: [...old.days, previous],
      date: previous,
    }));
    setReady(false);
    drag.setValue(0);
    wheelEffort.current = 0;
  }, [drag, setSession]);
  const appendRef = useRef(append);
  appendRef.current = append;
  const pan = useRef(
    PanResponder.create({
      onPanResponderGrant: () => {
        if (wheelResetTimer.current) clearTimeout(wheelResetTimer.current);
        wheelEffort.current = 0;
      },
      onMoveShouldSetPanResponder: (_, g) =>
        isActive.current && g.dy < -10 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderMove: (_, g) => {
        if (!isActive.current) return;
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
    if (!isActive.current) return;
    const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
    if (restoreOffset.current > 0) return;
    if (Math.abs(offset.current - contentOffset.y) > 1) draftAnchor.current = null;
    offset.current = contentOffset.y;
    // UIKit's on-drag can dismiss on the first diagonal movement, before a
    // row takes over. Wait for actual vertical scrolling by this finger.
    const gesture = composerDrag.current;
    if (nativeDragging.current && gesture && Math.abs(gesture.offset - contentOffset.y) >= 9) {
      composerDrag.current = null;
      if (gesture.axis !== "row") composerRef.current?.blur();
    }
    if (activeCaret.current) requestCaretLayout(false);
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
      if (
        Math.abs(pull.viewport - layoutMeasurement.height) > 1 ||
        Math.abs(pull.content - contentSize.height) > 1 ||
        Math.abs(pull.inset - contentInset.bottom) > 1 ||
        Math.abs(pull.topInset - contentInset.top) > 1
      ) {
        pull.active = false;
        setReady(false);
        drag.setValue(0);
      } else {
        const bottom = Math.max(
          -contentInset.top,
          contentSize.height - layoutMeasurement.height + contentInset.bottom,
        );
        const effort = Math.max(0, contentOffset.y - bottom);
        drag.setValue(Math.min(90, effort));
        setReady(effort >= 54);
      }
    }
    if (Platform.OS !== "ios" && contentOffset.y > max + 70) appendRef.current();
    const pending = pendingDay.current;
    if (pending) {
      const remaining = (positions.current[pending] ?? Infinity) - contentOffset.y;
      if (remaining > 21) return;
      pendingDay.current = null;
    }
    const visible = [...latest.current.days]
      .reverse()
      .find((day) => (positions.current[day] ?? Infinity) <= contentOffset.y + 60);
    if (visible && visible !== latest.current.date) setDate(visible);
  };
  const resetWheel = () => {
    wheelEffort.current = 0;
    setReady(false);
    Animated.spring(drag, { toValue: 0, useNativeDriver: false }).start();
  };
  const scrollAttempt = (deltaY: number) => {
    if (!isActive.current) return;
    if (deltaY && activeCaret.current) {
      manualCaretScroll.current = true;
      pendingCaretReveal.current = false;
      caretIntent.current += 1;
    }
    if (deltaY < 0 && !busy.current) cancelRevealDay();
    if (!Number.isFinite(deltaY) || !atBottom.current || deltaY <= 0 || busy.current) {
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
    Platform.OS === "web" ? { onWheel: (event: { deltaY: number }) => scrollAttempt(event.deltaY) } : {};
  const revealId = useRef("");
  const reveal = useCallback((id: string, view: View | null) => {
    if (!view || revealId.current !== id) return;
    revealId.current = "";
    requestAnimationFrame(() => {
      const feed = scroll.current?.getNativeScrollRef();
      if (!feed || !isActive.current) return;
      feed.measureInWindow((_x: number, top: number, _w: number, height: number) => {
        view.measureInWindow((_vx, y, _vw, h) => {
          if (!isActive.current || !h || !height) return;
          const amount = Math.min(y - top - 8, y + h - (top + height) + 10);
          if (amount > 0) scroll.current?.scrollTo({ y: offset.current + amount, animated: true });
          else if (y < top)
            scroll.current?.scrollTo({ y: Math.max(0, offset.current + y - top - 8), animated: true });
        });
      });
    });
  }, []);
  function setPhoto(value: string) {
    setSession((old) => ({ ...old, photoDrafts: { ...old.photoDrafts, [date]: value } }));
  }
  const choosingPhoto = useRef<symbol | null>(null);
  const [picking, setPicking] = useState(false);
  function cancelPick() {
    if (!choosingPhoto.current) return;
    choosingPhoto.current = null;
    setPicking(false);
    cancelPhotoChoice();
  }
  useEffect(() => () => {
    if (choosingPhoto.current) {
      choosingPhoto.current = null;
      cancelPhotoChoice();
    }
  }, []);
  async function pick(file?: File | string, replace = false) {
    if (inFlight.current || choosingPhoto.current) return;
    if (photo && !replace) {
      setError("Сначала отправь или убери выбранное фото.");
      return;
    }
    const choice = choosingPhoto.current = Symbol();
    setPicking(true);
    setOptions(false);
    setError("");
    try {
      const value = await (typeof file === "string"
        ? pastedMacPhoto(file)
        : file
          ? browserPhoto(file)
          : choosePhoto());
      if (value && choosingPhoto.current === choice && (store.getSnapshot().photoDrafts[date] || "") === photo)
        setPhoto(value);
    } catch {
      if (choosingPhoto.current === choice) setError("Не удалось открыть фото. Попробуй другое изображение.");
    } finally {
      if (choosingPhoto.current === choice) {
        choosingPhoto.current = null;
        setPicking(false);
      }
    }
  }
  useEffect(() => {
    if (Platform.OS !== "web" || !active) return;
    const node = composerRef.current as unknown as HTMLTextAreaElement | null;
    const paste = (event: ClipboardEvent | DragEvent) => {
      const data = "clipboardData" in event ? event.clipboardData : event.dataTransfer;
      const image = Array.from(data?.files ?? []).find((file) => file.type.startsWith("image/"));
      if (!image) return;
      event.preventDefault();
      if (photo) setError("Сначала отправь или убери выбранное фото.");
      else void pick(image);
    };
    const drag = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    node?.addEventListener("paste", paste);
    node?.addEventListener("drop", paste);
    node?.addEventListener("dragover", drag);
    return () => {
      node?.removeEventListener("paste", paste);
      node?.removeEventListener("drop", paste);
      node?.removeEventListener("dragover", drag);
    };
  }, [active, date, photo, recordingState.phase, expandedDay, structured]);
  useEffect(() => {
    if (!active || loading || !command || date !== command.date) return;
    const frame = requestAnimationFrame(() => {
      if (!isActive.current) return;
      handled(null);
      setOptions(false);
      setWeek(false);
      setCapture(null);
      setMeetingDay(null);
      setEditingEvent(undefined);
      requestedComposer.current = null;
      if (command.kind === "day") {
        setCalendarOpen(false);
        setCalendarRequest(value => value + 1);
        select(command.date);
      } else if (command.kind === "photo") {
        Keyboard.dismiss();
        if (photo) setOptions(true);
        else void pick();
      } else if (command.kind === "meeting") {
        Keyboard.dismiss();
        setMeetingDay(date);
      } else if (transport) {
        // A locked recording owns the bottom bar. The shortcut is still
        // for this day, but never interrupt recording or steal focus later
        // if the user moved on to another destination.
        requestedComposer.current = date;
      } else focusComposer();
    });
    return () => cancelAnimationFrame(frame);
  }, [active, loading, command, date, photo, structured, select, transport]);
  useEffect(() => {
    if (!requestedComposer.current) return;
    if (!active || requestedComposer.current !== date || week || meetingDay || editingEvent ||
        options || capture || bodyFocused || session.taskInputs[date]) {
      requestedComposer.current = null;
    } else if (!transport && !command) {
      requestedComposer.current = null;
      focusComposer();
    }
  }, [active, date, transport, command, week, meetingDay, editingEvent, options, capture, bodyFocused, session.taskInputs]);
  // During an explicit transfer, mount the iOS input without first showing it
  // above the outgoing WKWebView accessory. Its native focus event reveals it.
  useLayoutEffect(() => {
    if (!returningToInbox) return;
    const reveal = () => setReturningToInbox(null);
    if (!transferringFocus) return reveal();
    let hidden: ReturnType<typeof Keyboard.addListener> | undefined;
    let dismissal: number | undefined;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      const input = composerRef.current;
      if (!input || !isActive.current || latest.current.date !== returningToInbox) return reveal();
      // RN considers the input focused even when UIKit refuses. Release
      // only our unconfirmed request, never a later native first responder.
      const abandon = () => {
        if (pendingIOSFocus.current !== input) return;
        pendingIOSFocus.current = null;
        if (input === composerRef.current && isActive.current && latest.current.date === returningToInbox) {
          input.blur();
          if (!Keyboard.isVisible()) leaveBody();
        }
        reveal();
      };
      pendingIOSFocus.current = input;
      // The outgoing WK keyboard can hide during a successful transfer.
      // Give a queued focus or keyboardDidShow a chance to arrive first.
      hidden = Keyboard.addListener("keyboardDidHide", () => {
        if (dismissal === undefined) dismissal = requestAnimationFrame(() => {
          dismissal = undefined;
          if (!Keyboard.isVisible()) abandon();
        });
      });
      input.focus();
      fallback = setTimeout(abandon, 750);
    });
    return () => {
      pendingIOSFocus.current = null;
      hidden?.remove();
      if (dismissal !== undefined) cancelAnimationFrame(dismissal);
      if (fallback !== undefined) clearTimeout(fallback);
      cancelAnimationFrame(frame);
    };
  }, [returningToInbox, transferringFocus]);
  function leaveBody() {
    activeCaret.current = null;
    pendingCaretReveal.current = false;
    setBodyFocused(false);
    setEditorViewport(null);
  }
  function focusComposer() {
    if (!isActive.current || transport) return;
    if (Platform.OS === "ios" && bodyFocused && Keyboard.isVisible() && !structured) {
      // Keep the editor's focus and return button if UIKit declines. Its
      // own blur or the new input's onFocus will relinquish the editor.
      setReturningToInbox(date);
      return;
    }
    leaveBody();
    if (structured) return expand();
    requestAnimationFrame(() => {
      if (!isActive.current || (Platform.OS === "macos" && latest.current.date !== date)) return;
      const input = composerRef.current;
      input?.focus();
      if (Platform.OS === "macos" && bodyFocused) {
        const end = latest.current.draft.length;
        input?.setSelection(end, end);
      }
    });
  }
  function expand() {
    if (loading || !isActive.current || choosingPhoto.current || inFlight.current) return;
    setOptions(false);
    setError("");
    if (restoreTimer.current) clearTimeout(restoreTimer.current);
    cancelRevealDay();
    const first = positions.current[date] ?? 0;
    const y = Math.max(0, offset.current, first - 12);
    leaveBody();
    draftAnchor.current = { day: date, within: y - first };
    restoreOffset.current = y;
    setExpandedDay(date);
  }
  function discard() {
    const { drafts, documents, photoDrafts } = store.getSnapshot();
    const text = drafts[date] ?? "";
    const image = photoDrafts[date] ?? "";
    const document = documents?.[date];
    if (text || document || image) setDiscarded({ date, text, photo: image, document });
    setSession((old) => clearLocalDraft(old, date));
    setExpandedDay(undefined);
    setInputHeight(composerMinHeight);
    setError("");
  }
  function restore() {
    if (!discarded || date !== discarded.date) return;
    setSession((old) => old.drafts[date] || old.documents?.[date] || old.photoDrafts[date] ? old : {
      ...old,
      drafts: { ...old.drafts, [date]: discarded.text },
      photoDrafts: { ...old.photoDrafts, [date]: discarded.photo },
      documents: discarded.document ? { ...old.documents, [date]: discarded.document } : old.documents,
      draftVersion: (old.draftVersion ?? 0) + 1,
    });
    setDiscarded(undefined);
  }
  function clearDraft(submitted: string, document: DailySession["documents"]) {
    if (Platform.OS !== "web" && latest.current.date === date && latest.current.draft === submitted)
      composerRef.current?.clear();
    setSession((old) => (old.drafts[date] ?? "") === submitted && old.documents?.[date] === document?.[date] &&
      (old.photoDrafts[date] ?? "") === photo ? clearLocalDraft(old, date) : old);
    setInputHeight(composerMinHeight);
    haptic();
  }
  async function send(
    as: "message" | "note" | "task" = "message",
    submitted = store.getSnapshot().drafts[date] ?? "",
    record?: EditorMediaAction,
  ) {
    const documents = store.getSnapshot().documents;
    const document = documents?.[date];
    if (document && as !== "note") { expand(); return; }
    const value = submitted.trim();
    if (
      loading ||
      !isActive.current ||
      inFlight.current ||
      choosingPhoto.current ||
      (as !== "note" && !value && !photo)
    )
      return;
    setOptions(false);
    setError("");
    if (as === "message" && photo && value.length > 8192) {
      setError("Слишком длинная подпись. Открой текст и фото как заметку.");
      return;
    }
    const quick = as === "message" && !photo;
    if (!quick) inFlight.current = true;
    if (!quick) setSending(true);
    try {
      const id = await sendDraft(
        repository,
        photos,
        { date, text: value, photo, kind: as, document },
        (captureId) => {
          revealId.current = captureId;
          if (!quick) return;
          const current = store.getSnapshot();
          if (current.date === date && !current.drafts[date]) {
            if (Platform.OS !== "web") composerRef.current?.clear();
            setInputHeight(composerMinHeight);
          }
          haptic();
        },
        quick ? store : undefined,
      );
      if (!quick) clearDraft(submitted, documents);
      if (as === "note" && isActive.current) {
        setExpandedDay(undefined);
        props.onOpenDraft(id);
        const note = record && repository.getSnapshot().notes.find((n) => n.id === id);
        if (record && note) void recordings?.editorAction(record, note);
      } else if (isActive.current && as === "task") setReceipt("Задача добавлена");
      else if (isActive.current) AccessibilityInfo.announceForAccessibility("В инбоксе");
    } catch (error) {
      if (error instanceof PendingWrite) {
        // The global save alert can finish this write and clear this exact draft.
        // Leave the draft visible in its compact view until the retry succeeds.
        if (as === "note") setExpandedDay(undefined);
      } else setError(draftMessage(error));
    } finally {
      if (!quick) {
        inFlight.current = false;
        setSending(false);
      }
    }
  }
  async function recordMeeting() {
    if (!recordings || recordingState.phase !== "idle") return;
    setOptions(false);
    await recordings.start({ kind: "meeting", dailyDate: date });
    if (isActive.current) recordings.openActiveMeeting();
  }
  const { marked, counts } = useMemo(() => {
    const marked = new Set(notes.map(dailyNoteDate).filter((v): v is string => Boolean(v)));
    const counts = new Map<string, number>();
    for (const item of tasks)
      if (!item.checked && item.date) {
        counts.set(item.date, (counts.get(item.date) ?? 0) + 1);
        marked.add(item.date);
      }
    return { marked, counts };
  }, [notes, tasks]);
  const attachmentButton = (
    <IconButton
      name="plus"
      label="Добавить фото, заметку или встречу"
      testID="capture-options"
      colors={colors}
      disabled={loading || !active || sending || picking || recordingState.active?.kind === "voice"}
      onPress={() => {
        Keyboard.dismiss();
        setOptions(true);
      }}
      iconColor={colors.muted}
      style={{ width: 44, height: 44 }}
    />
  );
  const sendButton = structured ? null :
    draft.trim() || photo ? (
      <IconButton
        name="arrow-up"
        label="Отправить сообщение"
        testID="send-capture"
        keepTextFocus={composerFocused && !photo}
        colors={colors}
        iconColor={colors.onLime}
        disabled={loading || !active || sending || picking}
        onPress={() => void send()}
        style={{
          backgroundColor: colors.lime,
          width: 44,
          height: 44,
          borderRadius: desktop ? 10 : 22,
        }}
      />
    ) : (
      <RecordingMicrophone
        controller={recordings}
        state={recordingState}
        date={date}
        colors={colors}
        disabled={loading || !active}
        onTip={setTip}
      />
    );
  // Do not recreate the calendar, every capture, and the WK editors on a
  // keystroke. Parent changes (including theme, editor callbacks and data)
  // invalidate the view. Scroll and caret callbacks use refs for live values.
  const { header, feed, rail } = useMemo(() => {
    const wide = desktop && feedWidth >= 680;
    const planFor = (day: string): DayPlanProps => {
      const note = notes.find(n => dailyNoteDate(n) === day);
      const dayTasks = planTasks(tasks, day, note?.id, localDateKey());
      return {
        date: day, note, colors, repository, onOpen, desktop, active: active && !expanded, disabled: !!loading, wide,
        task: session.taskDrafts[day] ?? "", taskInput: session.taskInputs[day] ?? false,
        tasks: dayTasks, allTasks: tasks, agenda, onTasks, onEditTask: setEditingTask,
        onEditEvent: setEditingEvent, onDay: select,
        onMeeting: day => { Keyboard.dismiss(); setMeetingDay(day); },
        onTask: value => setSession(old => ({ ...old, taskDrafts: { ...old.taskDrafts, [day]: value } })),
        onTaskInput: value => setSession(old => ({ ...old, taskInputs: { ...old.taskInputs, [day]: value } })),
        onSaveTask: async text => {
          setError("");
          try {
            const saved = await sendDraft(repository, photos,
              { date: day, text: text.trim(), photo: "", kind: "task", inline: true }, () => {});
            setSession(old => old.taskDrafts[day] !== text ? old : {
              ...old,
              taskDrafts: { ...old.taskDrafts, [day]: "" },
              taskInputs: { ...old.taskInputs, [day]: false },
            });
            return saved;
          } catch (error) {
            if (!(error instanceof PendingWrite)) setError(draftMessage(error));
          }
        },
      };
    };
    return {
      rail: wide && (
        <SwipeScrollView key={date} testID="daily-plan-scroll" keyboardShouldPersistTaps="handled"
          style={{ flexGrow: 0, flexShrink: 0, width: Math.min(360, Math.max(284, Math.round(feedWidth * .33))) }}
          contentContainerStyle={{ paddingRight: 26, paddingBottom: 20 }}>
          <View style={[s.planCard, { backgroundColor: desktopPanel(colors), borderColor: colors.line }]}>
            <DayPlan {...planFor(date)} />
          </View>
        </SwipeScrollView>
      ),
      header: (
        <DateHeader
          key={calendarRequest}
          expanded={calendarOpen}
          setExpanded={setCalendarOpen}
          date={date}
          active={active && !expanded}
          onSelect={select}
          colors={colors}
          marked={marked}
          showWeek={() => setWeek(true)}
          agenda={agenda}
          typing={compactCalendar}
          focusComposer={!desktop && bodyFocused && !transport ? focusComposer : undefined}
          desktop={desktop}
        />
      ),
      feed: (
        <SwipeScrollView
          ref={scroll}
          directionalLockEnabled
          testID="daily-scroll"
          onLayout={(e) => {
            if (!isActive.current) return;
            // A keyboard or growing composer changes available space. Do
            // not reflow all the preceding empty days below the cursor.
            const measured = e.nativeEvent.layout.height;
            setFeedHeight(old => Math.max(old, measured));
            viewportHeight.current = e.nativeEvent.layout.height;
            atBottom.current = contentHeight.current <= viewportHeight.current + offset.current + 8;
            requestCaretLayout(true);
          }}
          onContentSizeChange={(_, height) => {
            const changed = Math.abs(contentHeight.current - height) > 0.5;
            contentHeight.current = height;
            if (!isActive.current) return;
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
            atBottom.current = height <= viewportHeight.current + offset.current + 8;
            if (changed) requestCaretLayout(true);
          }}
          onScroll={handleScroll}
          onTouchStart={({ nativeEvent }) => {
            draftAnchor.current = null;
            restoreOffset.current = 0;
            composerDrag.current = holdKeyboardDuringSwipe && Keyboard.isVisible()
              ? { x: nativeEvent.pageX, y: nativeEvent.pageY, offset: offset.current }
              : null;
            if (!busy.current && pendingDay.current) cancelRevealDay();
          }}
          onTouchMove={holdKeyboardDuringSwipe ? ({ nativeEvent }) => {
            const gesture = composerDrag.current;
            if (gesture && !gesture.axis)
              gesture.axis = horizontalIntent(nativeEvent.pageX - gesture.x, nativeEvent.pageY - gesture.y);
          } : undefined}
          {...(Platform.OS === "ios"
            ? {
                alwaysBounceVertical: true,
                onScrollBeginDrag: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
                  if (!isActive.current) return;
                  cancelRevealDay();
                  nativeDragging.current = true;
                  manualCaretScroll.current = true;
                  pendingCaretReveal.current = false;
                  caretIntent.current += 1;
                  const { layoutMeasurement, contentSize, contentInset } = event.nativeEvent;
                  nativePull.current = {
                    active: !Keyboard.isVisible(),
                    viewport: layoutMeasurement.height,
                    content: contentSize.height,
                    inset: contentInset.bottom,
                    topInset: contentInset.top,
                  };
                  setReady(false);
                  drag.setValue(0);
                },
                onScrollEndDrag: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
                  if (!isActive.current) return;
                  nativeDragging.current = false;
                  composerDrag.current = null;
                  const pull = nativePull.current;
                  const { contentOffset, layoutMeasurement, contentSize, contentInset } = event.nativeEvent;
                  const unchanged =
                    Math.abs(pull.viewport - layoutMeasurement.height) <= 1 &&
                    Math.abs(pull.content - contentSize.height) <= 1 &&
                    Math.abs(pull.inset - contentInset.bottom) <= 1 &&
                    Math.abs(pull.topInset - contentInset.top) <= 1;
                  const bottom = Math.max(
                    -contentInset.top,
                    contentSize.height - layoutMeasurement.height + contentInset.bottom,
                  );
                  const committed = pull.active && unchanged && contentOffset.y - bottom >= 54;
                  pull.active = false;
                  if (committed) appendRef.current();
                  else {
                    setReady(false);
                    drag.setValue(0);
                  }
                },
              }
            : {})}
          scrollEventThrottle={16}
          keyboardShouldPersistTaps="handled"
          // React Native Web also blurs on programmatic scroll-to-reveal.
          keyboardDismissMode={Platform.OS === "web" || holdKeyboardDuringSwipe ? "none" : "on-drag"}
          contentContainerStyle={[s.feed, desktop && s.desktopFeed]}
          {...wheelProps}
        >
          {days.map((day) => (
            <View
              key={day}
              testID={`daily-day-${day}`}
              style={days.length > 1 && { minHeight: Math.max(240, feedHeight - 112) }}
              onLayout={(e) => {
                layoutDay(day, e.nativeEvent.layout.y);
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
                desktop={desktop}
                active={active && !expanded}
                recordings={recordings}
                recordingState={recordingState}
                allNotes={notes}
                plan={wide ? undefined : planFor(day)}
                reveal={reveal}
                photos={photos}
                onCapture={(day, item, deleting, target, point) => setCapture({ day, item, deleting, target, point })}
                previous={day !== days[0]}
                delivery={props.delivery}
                hintStore={hintStore}
              />
            </View>
          ))}
          <View {...(Platform.OS === "ios" ? {} : pan.panHandlers)}>
            <Animated.View
              style={[s.boundary, compactCalendar && { minHeight: 56 },
                { transform: [{ translateY: Animated.multiply(drag, -0.3) }] }]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Показать предыдущий день"
                testID="previous-day"
                onPress={append}
                style={[s.boundaryButton, compactCalendar && { flexDirection: "row", minHeight: 56 }]}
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
                    ? "Отпусти, чтобы перейти"
                    : (compactCalendar ? "" : desktop ? "Предыдущий день · " : "Потяни вверх · ") +
                      dayFormat.format(dateFromKey(addDays(days.at(-1)!, -1)))}
                </Text>
              </Pressable>
            </Animated.View>
          </View>
        </SwipeScrollView>
      ),
    };
  }, [
      props,
      date,
      calendarRequest,
      expanded,
      calendarOpen,
      days,
      session.taskDrafts,
      session.taskInputs,
      marked,
      compactCalendar,
      holdKeyboardDuringSwipe,
      bodyFocused,
      transport,
      structured,
      hintStore,
      feedWidth,
      feedHeight,
      layoutDay,
      editorViewport,
      ready,
      append,
      drag,
      pan,
      onCaret,
      requestCaretLayout,
      reveal,
      setSession,
    ],
  );
  const fullDraft = expandedDay === date && (
    <ExpandedDraft key={date} {...{ date, store, colors, dark, desktop, active, sending, error, recordings, discard }}
      render={props.renderDraft}
      collapse={() => { if (!inFlight.current) setExpandedDay(undefined); }}
      create={(record) => void send("note", undefined, record)}
    />
  );
  if (fullDraft && Platform.OS !== "ios") return fullDraft;
  const inbox = (
    <View
      ref={inboxFrame}
      {...(Platform.OS === "web" && !desktop ? { dataSet: { mobileInbox: "true" } } : {})}
      style={[s.root, desktop && s.desktopRoot, desktop && { backgroundColor: desktopCanvas(colors) }]}
      onLayout={Platform.OS === "web" ? undefined : (event) => {
        const height = event.nativeEvent.layout.height;
        if (height > 0) setAvailableHeight(Math.round(height));
      }}
      pointerEvents={active && !expanded ? "auto" : "none"}
      accessibilityElementsHidden={!active || expanded}
      importantForAccessibility={active && !expanded ? "auto" : "no-hide-descendants"}
      {...webA11y({ hidden: !active || expanded })}
    >
      {header}
      <View testID="daily-columns" style={s.columns}
        onLayout={desktop ? event => setFeedWidth(event.nativeEvent.layout.width) : undefined}>
        <View style={[s.stream, desktop && { flexDirection: "column-reverse" }]}>
          {feed}
          <View>
      {picking && (
        <View testID="picking-photo" style={[controls.row, { paddingHorizontal: 16 }]}>
          <Text accessibilityLiveRegion="polite" style={{ color: colors.muted, flex: 1 }}>Открываем фото…</Text>
          <IconButton name="x" colors={colors} label="Отменить выбор фото" testID="cancel-photo" onPress={cancelPick} />
        </View>
      )}
      {discarded && !bodyFocused && !draft && !structured && !photo && (
        <Pressable testID="restore-draft" accessibilityRole="button" onPress={restore}
          style={{ minHeight: 44, alignSelf: "center", justifyContent: "center", paddingHorizontal: 16 }}>
          <Text accessibilityLiveRegion="polite" style={{ color: colors.accent }}>Вернуть черновик</Text>
        </Pressable>
      )}
      {tip && !bodyFocused && !transport && !holding && !draft && !photo && !recordingError && (
        <Pressable
          testID="hands-free"
          accessibilityRole="button"
          accessibilityLabel="Записать без удержания"
          onPress={() => {
            setTip(false);
            void recordings?.start({ kind: "voice", dailyDate: date });
          }}
          style={[s.coach, { backgroundColor: colors.surface, borderColor: colors.line }]}
        >
          <Text style={{ color: colors.muted, fontSize: 13, flexShrink: 1 }}>Удерживай микрофон или</Text>
          <Text style={{ color: colors.accent, fontSize: 13, fontWeight: "600" }}>запиши без рук</Text>
        </Pressable>
      )}
      {Boolean(error) && (
        <View style={[controls.row, { paddingHorizontal: 16 }]}>
          <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 14, flex: 1 }}>
            {error}
          </Text>
          <IconButton name="x" colors={colors} label="Закрыть" onPress={() => setError("")} />
        </View>
      )}
      {/* Keep the desktop draft mounted so a click into the note never moves
          the text under the pointer. Phones swap inputs above the keyboard. */}
      {!transport && (
        <View
          // Keep the focused UITextView attached to the same parent when
          // opacity and pointer events change. Fabric can otherwise flatten it.
          collapsable={Platform.OS !== "ios"}
          pointerEvents={transferringFocus ? "none" : "auto"}
          accessibilityElementsHidden={transferringFocus}
          style={[s.composer, desktop && s.desktopComposer, { backgroundColor: desktop ? desktopCanvas(colors) : colors.background },
            !desktop && bodyFocused && !transferringFocus && { display: "none" },
            transferringFocus && { position: "absolute", bottom: 0, left: 0, right: 0, opacity: 0 }]}
        >
          <View
            onLayout={desktop ? (event) => setComposerWidth(event.nativeEvent.layout.width) : undefined}
            testID="composer-shell"
            {...(Platform.OS === "web" && docked ? { dataSet: { inboxDocked: "true" } } : {})}
            style={[
              s.composerShell,
              desktop && s.desktopComposerShell,
              stacked && { minHeight: 102 },
              {
                backgroundColor: colors.surface,
                borderColor: composerFocused ? colors.accent : colors.line,
              },
            ]}
          >
            {/* Two side buttons can be taller than a short draft. Let a
                press above its first line focus the same field, keeping
                selection, scrolling and both button columns in front. */}
            {stacked && !holding && (
              <Pressable
                accessible={false}
                tabIndex={-1}
                disabled={loading || !active || sending}
                {...(Platform.OS === "web" && composerFocused
                  ? {
                      onMouseDown: (event: { button: number; preventDefault(): void }) => {
                        if (event.button === 0) event.preventDefault();
                      },
                    }
                  : {})}
                onPress={() => composerRef.current?.focus()}
                style={{ position: "absolute", left: composerSide, right: composerSide, top: 0, bottom: 0 }}
              />
            )}
            {!holding && attachmentButton}
            {!holding && !!photo && (
              <Pressable
                onPress={() => setPhoto("")}
                testID="discard-photo"
                disabled={sending || picking}
                accessibilityLabel="Убрать фото"
                accessibilityRole="button"
                style={[s.thumb, stacked && { position: "absolute", left: composerPadding, top: 5, width: 44 }]}
              >
                <Image
                  source={{ uri: photo }}
                  testID="draft-photo"
                  accessibilityLabel="Выбранное фото"
                  style={{ width: 42, height: 42, borderRadius: 13 }}
                />
                <View style={[s.thumbX, { backgroundColor: colors.text }]}>
                  <Icon name="x" size={13} color={colors.background} />
                </View>
              </Pressable>
            )}
            {holding ? (
              <VoiceRecordingHint state={recordingState} controller={recordings} colors={colors} />
            ) : structured ? (
              <Pressable accessibilityRole="button" testID="structured-draft" onPress={expand}
                style={{ flex: 1, minHeight: 44, padding: 6, justifyContent: "center" }}>
                <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 13 }}>Черновик заметки</Text>
                <Text numberOfLines={2} style={{ color: colors.text, fontSize: 16 }}>{draft || "Продолжить"}</Text>
              </Pressable>
            ) : (
              <ComposerInput
                // UIKit retains the foreground attributes of native-owned text.
                // Recreate only this field on a theme change using the saved draft.
                key={
                  Platform.OS === "web"
                    ? "composer"
                    : `${date}:${dark ? "dark" : "light"}:${session.draftVersion || 0}`
                }
                ref={composerRef}
                testID="daily-composer"
                onFocus={() => {
                  if (pendingIOSFocus.current) {
                    pendingIOSFocus.current = null;
                    setReturningToInbox(null);
                  }
                  if (isActive.current) {
                    leaveBody();
                    setComposerFocused(true);
                  } else composerRef.current?.blur();
                }}
                onBlur={() => setComposerFocused(false)}
                accessibilityLabel="Быстрая заметка"
                placeholder={
                  photo
                    ? "Подпись к фото…"
                    : date === localDateKey()
                      ? "Записать мысль…"
                      : "В инбокс · " + compactDate.format(dateFromKey(date))
                }
                placeholderTextColor={colors.muted}
                multiline
                numberOfLines={Platform.OS === "web" ? 1 : undefined}
                onContentSizeChange={
                  Platform.OS !== "macos"
                    ? undefined
                    : (event) => {
                        const live = store.getSnapshot();
                        // AppKit can report the previous multiline size after
                        // clearing, switching days or returning from a sheet.
                        if (live.date === date && live.drafts[date])
                          setInputHeight(Math.max(composerMinHeight, event.nativeEvent.contentSize.height));
                      }
                }
                value={draft}
                editable={!loading && active && !expanded && !sending}
                onChangeText={setDraft}
                {...(Platform.OS === "macos"
                  ? {
                      // AppKit replaces the entire readable type list here.
                      // Keep plain text available alongside PNG and TIFF.
                      pastedTypes: ["string", "image"],
                      onPaste: (event: {
                        nativeEvent: { dataTransfer?: { files?: { uri?: string }[] } };
                      }) => {
                        const files = event.nativeEvent.dataTransfer?.files ?? [];
                        if (files.length === 1 && files[0].uri) void pick(files[0].uri);
                      },
                      keyDownEvents: [{ key: "Enter", metaKey: true }],
                      onKeyDown: (event: {
                        nativeEvent: {
                          key: string;
                          metaKey?: boolean;
                          shiftKey?: boolean;
                          altKey?: boolean;
                          ctrlKey?: boolean;
                          repeat?: boolean;
                        };
                      }) => {
                        const key = event.nativeEvent;
                        if (
                          key.key === "Enter" &&
                          key.metaKey &&
                          !key.shiftKey &&
                          !key.altKey &&
                          !key.ctrlKey &&
                          !key.repeat
                        )
                          void send();
                      },
                    }
                  : {})}
                onKeyPress={(event) => {
                  if (Platform.OS === "macos") return;
                  const native = event.nativeEvent as unknown as {
                    key: string;
                    metaKey?: boolean;
                    ctrlKey?: boolean;
                  };
                  if (
                    native.key === "Enter" &&
                    (native.metaKey || native.ctrlKey) &&
                    !(native as { shiftKey?: boolean }).shiftKey &&
                    !(native as { isComposing?: boolean }).isComposing
                  ) {
                    event.preventDefault();
                    // WebKit can deliver the key before React has committed the
                    // preceding input event. Read this field's current value.
                    const value =
                      Platform.OS === "web"
                        ? (event.currentTarget as unknown as HTMLTextAreaElement).value
                        : undefined;
                    void send("message", value);
                  }
                }}
                style={[
                  s.composerInput,
                  Platform.OS === "ios"
                    ? { maxHeight: draft ? composerLimit : composerMinHeight }
                    : [s.composerSlot, { height: draft ? Math.min(inputHeight, composerLimit) : composerMinHeight }],
                  stacked && !!photo && { paddingLeft: 8 },
                  {
                    color: colors.text,
                    backgroundColor: "transparent",
                  },
                ]}
              />
            )}
            {longDraft && (
              <IconButton
                name="maximize2"
                colors={colors}
                label="Развернуть черновик"
                testID="expand-draft"
                onPress={expand}
                disabled={sending || picking}
                style={{
                  width: desktop ? 36 : 44,
                  height: 44,
                  ...(stacked ? { position: "absolute", right: composerPadding, top: 5 } : {}),
                }}
              />
            )}
            {desktop && !holding && !photo && !draft && !structured && (
              <IconButton
                name="image"
                label="Добавить фото"
                testID="quick-photo"
                colors={colors}
                iconColor={colors.muted}
                disabled={loading || !active || sending || picking}
                onPress={() => void pick()}
              />
            )}
            {desktop && composerWidth >= 415 && !photo && !longDraft && !holding && (
              <Text pointerEvents="none" style={{ fontSize: 12, color: colors.muted, marginHorizontal: 6, lineHeight: 44 }}>
                {commandKey} ↵
              </Text>
            )}
            {sendButton}
          </View>
        </View>
      )}
          </View>
        </View>
        {rail}
        {desktop && calendarOpen && <Pressable {...dismissArea} testID="dismiss-calendar" accessibilityRole="button"
          accessibilityLabel="Закрыть календарь" onPress={() => setCalendarOpen(false)}
          style={StyleSheet.absoluteFill} />}
      </View>
      {Boolean(receipt) && !error && !draft && !photo && (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            bottom: 80,
            alignSelf: "center",
            paddingHorizontal: 15,
            paddingVertical: 8,
            backgroundColor: colors.limeSoft,
            borderRadius: 20,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
          }}
        >
          <Icon name="check" size={16} color={colors.accent} />
          <Text accessibilityLiveRegion="polite" style={{ color: colors.text, fontSize: 14 }}>
            {receipt}
          </Text>
        </View>
      )}
      {options && (
        <Sheet colors={colors} title="Добавить" close={() => setOptions(false)}>
          <Action
            label={photo ? "Заменить фото" : "Фото"}
            colors={colors}
            icon="image-plus"
            testID="pick-photo"
            onPress={() => void pick(undefined, !!photo)}
          />
          <Action
            label={draft.trim() || photo || structured ? "Развернуть черновик" : "Длинная заметка"}
            colors={colors}
            icon="file-text"
            detail="Можно свернуть и продолжить позже"
            testID="draft-to-note"
            onPress={expand}
          />
          {!photo && !structured && Boolean(draft.trim()) && (
            <Action
              label="Задача на день"
              icon="list-checks"
              colors={colors}
              testID="draft-to-task"
              onPress={() => void send("task")}
            />
          )}
          <Rule colors={colors} />
          <Action
            label="Запланировать встречу"
            icon="calendar"
            colors={colors}
            testID="schedule-meeting"
            onPress={() => {
              setOptions(false);
              setMeetingDay(date);
            }}
          />
          {recordings && (
            <Action
              label="Голосовое без удержания"
              icon="mic"
              colors={colors}
              testID="start-voice"
              disabled={recordingState.phase !== "idle"}
              onPress={() => {
                setOptions(false);
                void recordings.start({ kind: "voice", dailyDate: date });
              }}
            />
          )}
          {recordings && (
            <Action
              label="Записать встречу сейчас"
              detail="Включить микрофон и открыть заметку"
              icon="mic"
              colors={colors}
              testID="record-meeting"
              disabled={recordingState.phase !== "idle"}
              onPress={recordMeeting}
            />
          )}
        </Sheet>
      )}
      {week && (
        <WeekAgenda
          onEdit={setEditingEvent}
          colors={colors}
          index={agenda}
          day={date}
          counts={counts}
          close={() => setWeek(false)}
          onDay={(day) => {
            setWeek(false);
            select(day);
          }}
          add={(day) => {
            setWeek(false);
            setMeetingDay(day);
          }}
          onOpen={(event) => {
            if (event.calendar) return setEditingEvent(event);
            const id = repository.openOccurrence(event);
            if (id) {
              setWeek(false);
              select(event.date);
              onOpen(id);
            }
          }}
        />
      )}
      {editingTask && (
        <TaskSheet task={editingTask} colors={colors} repository={repository}
          onOpen={onOpen} close={() => setEditingTask(undefined)} />
      )}
      {editingEvent && (
        <OccurrenceSheet event={editingEvent} colors={colors} index={agenda} repository={repository}
          onOpen={(id, source) => {
            setWeek(false);
            if (editingEvent.date !== date) select(editingEvent.date);
            onOpen(id, source);
          }}
          close={() => setEditingEvent(undefined)} />
      )}
      {meetingDay && (
        <MeetingSheet
          index={agenda}
          colors={colors}
          date={meetingDay}
          close={() => setMeetingDay(null)}
          save={(values) => {
            const id = repository.schedule(values);
            if (!id) return false;
            setMeetingDay(null);
            if (values.date !== date) select(values.date);
            onOpen(id);
            return true;
          }}
        />
      )}
      {capture && (
        <CaptureActions
          {...capture}
          recording={!!capture.item.noteId && recordingState.active?.kind === "meeting" &&
            (recordingState.active.noteId ?? recordingState.active.id) === capture.item.noteId}
          delivery={props.delivery}
          onRetry={props.onRetry}
          onDeleted={props.onDeleted}
          close={() => setCapture(null)}
          photos={photos}
          repository={repository}
          colors={colors}
          onOpen={onOpen}
        />
      )}
    </View>
  );
  if (Platform.OS !== "ios") return inbox;
  return (
    <>
      {fullDraft && props.underlayHeader && (
        <View pointerEvents="none" accessibilityElementsHidden>{props.underlayHeader}</View>
      )}
      {inbox}
      {fullDraft}
    </>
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
  desktopRoot: { maxWidth: 1170, paddingTop: 6 },
  columns: { flexDirection: "row", flex: 1, minHeight: 0 },
  stream: { flex: 1, minHeight: 0, minWidth: 0 },
  planCard: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 15, paddingVertical: 11 },
  planTitle: { fontSize: 15, fontWeight: "600", letterSpacing: -.2 },
  desktopCalendar: {
    zIndex: 20,
    position: "relative",
    marginHorizontal: 28,
  },
  desktopDateHeading: {
    minHeight: 72,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingBottom: 3,
  },
  desktopDateTitleButton: {
    width: "100%",
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: titleGap,
    minHeight: 44,
  },
  desktopDateMeasure: { position: "absolute", left: 0, right: 0, top: 0, alignItems: "flex-start", opacity: 0 },
  desktopDateTitle: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: "500",
    letterSpacing: -.2,
  },
  desktopDayControls: { flexDirection: "row", alignItems: "center", gap: 4 },
  desktopCalendarArrow: { width: 32, height: 34, borderRadius: 7 },
  desktopToday: {
    minHeight: 34,
    paddingHorizontal: 13,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 7,
    justifyContent: "center",
  },
  desktopCalendarPopover: {
    position: "absolute",
    right: 0,
    top: 66,
    width: 336,
    borderRadius: 12,
    paddingHorizontal: 12,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOpacity: 0.18,
    shadowRadius: 16,
    elevation: 12,
  },
  desktopMonthHeading: {
    height: 53,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  desktopFeed: { paddingHorizontal: 28, paddingBottom: 8 },
  desktopDay: { paddingBottom: 30 },
  desktopComposer: {
    paddingHorizontal: 28,
    paddingTop: 0,
    paddingBottom: 12,
    width: "100%",
    maxWidth: 836,
    alignSelf: "center",
  },
  desktopComposerShell: { borderRadius: 13, paddingHorizontal: 6,
    ...(Platform.OS === "web" && { boxShadow: "0px 2px 6px rgba(0,0,0,0.05)" }) },
  calendar: { paddingHorizontal: 20 },
  calendarTitle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  monthButton: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    gap: 10,
  },
  monthLabel: { flexShrink: 1, fontSize: 16, fontWeight: "600" },
  today: { minHeight: 44, paddingLeft: 10, justifyContent: "center" },
  weekLabels: { flexDirection: "row" },
  weekLabel: {
    width: "14.2857%",
    textAlign: "center",
    fontSize: 11,
    lineHeight: 23,
  },
  calendarPanel: { overflow: "hidden", marginBottom: 4 },
  calendarLayer: { position: "absolute", top: 0, left: 0, right: 0 },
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
  day: { paddingBottom: 20 },
  dayHeading: { flexDirection: "row", alignItems: "center", gap: 16, paddingTop: 42, paddingBottom: 16 },
  dayRule: { height: 1, flex: 1 },
  dayLabel: { fontSize: 18, fontWeight: "700", letterSpacing: -0.35, flexShrink: 1, textAlign: "center" },
  sectionHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 46,
  },
  sectionTitle: { fontSize: 18, fontWeight: "600", letterSpacing: -0.35 },
  taskTools: { flexDirection: "row", alignItems: "center", flexShrink: 1, gap: 3 },
  inlineNote: { flexDirection: "row-reverse", alignItems: "flex-start", paddingVertical: 3 },
  taskRow: { flexDirection: "row", alignItems: "flex-start" },
  taskLink: {
    flex: 1,
    flexDirection: "row",
    minHeight: 44,
    alignItems: "center",
    paddingVertical: 6,
    gap: 6,
  },
  taskText: { flex: 1, fontSize: 16, lineHeight: 23 },
  emptyText: { fontSize: 15, lineHeight: 23, paddingVertical: 6 },
  sectionRule: { marginTop: 12, marginBottom: 5 },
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
  coach: {
    alignSelf: "center",
    flexDirection: "row",
    gap: 4,
    paddingHorizontal: 14,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 44,
    alignItems: "center",
  },
  thumb: { height: 44, width: 52, alignItems: "center", justifyContent: "center" },
  thumbX: {
    position: "absolute",
    right: 0,
    top: -1,
    borderRadius: 9,
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 8,
  },
  composerShell: {
    flexDirection: "row",
    alignItems: "flex-end",
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    // Keep absolute photo/expand targets in the same 44 pt columns as
    // the in-flow attachment and send controls, outside the text field.
    padding: composerPadding,
    borderWidth: 1,
    borderRadius: 24,
    shadowColor: "#151820",
    shadowOpacity: 0.055,
    shadowRadius: 9,
    shadowOffset: { width: 0, height: 2 },
  },
  composerSlot: { flex: 1, width: 0, minWidth: 0 },
  composerInput: {
    minHeight: composerMinHeight,
    borderWidth: 0,
    paddingHorizontal: 3,
    ...(Platform.OS === "web"
      ? { paddingVertical: 0, borderColor: "transparent", borderTopWidth: composerTop, borderBottomWidth: composerBottom }
      : { paddingTop: composerTop, paddingBottom: composerBottom }),
    fontSize: 16,
    lineHeight: composerLineHeight,
  },
});
