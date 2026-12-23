import { useEffect, useMemo, useState } from "react";
import { EventActions } from "./PlanActions";
import { useDismissSwipe } from "./SwipeActions";
import { LinkChoices } from "./LinkChoices";
import { documentLinks, webLink } from "../../editor/src/external-links";
import { calendarNote } from "./calendar-events";
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Action, DialogActions, Choice, controls, DateChoice, Field, Sheet } from "./Controls";
import {
  allDay,
  dailyAgenda,
  happeningNow,
  endsAt,
  eventForNote,
  initialMeeting,
  localTime,
  meetingBrief,
  occurrenceDraft,
  overlaps,
  planValid,
  repeats,
  type AgendaIndex,
  type Event,
  type MeetingDraft,
  type Repeat,
} from "./agenda";
import { addDays, dateFromKey, localDateKey } from "./daily";
import { dayLabel, type OpenSource } from "./library";
import type { Note } from "./model";
import type { NotesRepository } from "./repository";
import type { AppColors } from "./theme";
import { Icon, IconButton, useDesktop, webA11y } from "./Ui";

function formattedTime(raw: string) {
  const digits = raw.trim().replace(/[.,]/g, ":");
  if (/^\d{3,4}$/.test(digits)) return digits.slice(0, -2).padStart(2, "0") + ":" + digits.slice(-2);
  if (/^\d:\d{2}$/.test(digits)) return "0" + digits;
  return digits;
}

export function MeetingSheet({
  colors,
  date,
  close,
  save,
  event,
  unschedule,
  seed,
  index,
  editSeries,
}: {
  index: AgendaIndex;
  editSeries?: () => void;
  colors: AppColors;
  date: string;
  close: () => void;
  save: (draft: MeetingDraft) => boolean;
  event?: Event;
  unschedule?: () => boolean;
  seed?: string;
}) {
  const [failed, setFailed] = useState(false);
  const [values, set] = useState<MeetingDraft>(
    () => event || { ...initialMeeting(date), title: seed?.trim().slice(0, 180) || "" },
  );
  const [time, setTime] = useState(values.time);
  const [chooseRepeat, setChooseRepeat] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [wholeDay, setWholeDay] = useState(allDay(values));
  const [customDuration, setCustomDuration] = useState(false);
  const [more, setMore] = useState(false);
  const child = event && (event.virtual || event.rootId !== event.note.id);
  const draft = {
    ...values,
    time: wholeDay ? "00:00" : formattedTime(time),
    minutes: wholeDay ? 1440 : values.minutes,
  };
  const valid = planValid(draft);
  const startConflict = !!event && index.seriesStartConflict(event, draft);
  const conflicts = startConflict ? [] : overlaps(index, draft, event);
  const change = (patch: Partial<MeetingDraft>) => {
    setFailed(false);
    set((prev) => ({ ...prev, ...patch }));
  };
  const submit = (action: () => boolean) => {
    Keyboard.dismiss();
    try {
      if (action()) return;
    } catch {
      // An exhausted series exception list must also leave the form intact.
    }
    setFailed(true);
  };
  const removingSeries = Boolean(event && event.repeat !== "none" && !child);
  return (
    <Sheet
      colors={colors}
      close={close}
      title={removingSeries ? "Изменить серию" : event ? "Изменить встречу" : "Новая встреча"}
      footer={
        <>
          {(failed || startConflict) && (
            <Text
              accessibilityRole="alert"
              testID="meeting-save-error"
              style={{ color: colors.danger, marginBottom: 8 }}
            >
              {startConflict
                ? "Эта дата уже занята или исключена из серии. Выбери другую дату начала."
                : "Не удалось сохранить встречу. Проверь, не изменились ли заметка или параметры повтора."}
            </Text>
          )}
          <DialogActions colors={colors} cancel={close} mobileCancel={false}>
            <Action
              colors={colors}
              icon={event ? "check" : "calendar"}
              primary
              disabled={!valid || startConflict}
              testID="meeting-save"
              label={event ? "Сохранить" : "Создать встречу"}
              onPress={() => valid && !startConflict && submit(() => save(draft))}
            />
          </DialogActions>
        </>
      }
    >
      <Field
        colors={colors}
        draft
        testID="meeting-title"
        value={values.title}
        onChangeText={(title) => change({ title })}
        placeholder="Название встречи"
        accessibilityLabel="Название встречи"
        maxLength={180}
        returnKeyType="done"
        style={{ fontSize: 18, fontWeight: "600" }}
      />
      <DateChoice colors={colors} value={values.date} onChange={(next) => next && change({ date: next })} />
      {wholeDay ? (
        <View style={controls.wrap}>
          <Choice
            colors={colors}
            label="Весь день"
            selected
            testID="meeting-daylong"
            onPress={() => {
              setWholeDay(false);
              setTime("10:00");
              change({ minutes: 30 });
            }}
          />
        </View>
      ) : (
        <>
          <View style={controls.row}>
            <Field
              colors={colors}
              value={time}
              onChangeText={setTime}
              onBlur={() => setTime(formattedTime(time))}
              onSubmitEditing={Keyboard.dismiss}
              selectTextOnFocus
              placeholder="ЧЧ:ММ"
              maxLength={5}
              keyboardType="numbers-and-punctuation"
              accessibilityLabel="Время начала"
              testID="meeting-time"
              style={{ width: 95, textAlign: "center", fontSize: 19, fontVariant: ["tabular-nums"] }}
            />
            <Text style={{ flex: 1, color: colors.muted, fontSize: 15 }}>
              {valid ? "до " + endsAt(draft) : "Проверь время и дату"}
            </Text>
            <Choice
              label="Сейчас"
              testID="meeting-now"
              colors={colors}
              onPress={() => {
                setTime(localTime());
                change({ date: localDateKey() });
              }}
            />
          </View>
          <View style={controls.wrap}>
            {[15, 30, 60].map((minutes) => (
              <Choice
                key={minutes}
                label={minutes + " мин"}
                colors={colors}
                selected={minutes === draft.minutes}
                onPress={() => change({ minutes })}
              />
            ))}
            <Choice
              label={![15, 30, 60].includes(draft.minutes) ? draft.minutes + " мин" : "Ещё"}
              colors={colors}
              selected={![15, 30, 60].includes(draft.minutes)}
              testID="meeting-duration"
              onPress={() => setCustomDuration((prev) => !prev)}
            />
          </View>
          {conflicts.length > 0 && (
            <Text testID="meeting-overlap" style={{ fontSize: 14, lineHeight: 19, color: colors.danger }}>
              В это время уже есть встреча «{conflicts[0].title}» в {conflicts[0].time}. Обе можно оставить.
            </Text>
          )}
          {customDuration && (
            <Field
              colors={colors}
              keyboardType="number-pad"
              accessibilityLabel="Длительность в минутах"
              testID="duration-minutes"
              placeholder="Длительность в минутах"
              selectTextOnFocus
              value={String(draft.minutes || "")}
              onChangeText={(value) => change({ minutes: Number(value.replace(/[^0-9]/g, "")) })}
              maxLength={4}
            />
          )}
          {customDuration && (
            <Choice
              colors={colors}
              label="Весь день"
              testID="meeting-daylong"
              onPress={() => setWholeDay(true)}
            />
          )}
        </>
      )}
      {!child && (
        <>
          <Pressable
            accessibilityRole="button"
            testID="meeting-repeat"
            accessibilityLabel={"Повтор · " + repeats[values.repeat]}
            accessibilityState={{ expanded: chooseRepeat }}
            {...webA11y({ expanded: chooseRepeat })}
            onPress={() => {
              Keyboard.dismiss();
              setChooseRepeat((v) => !v);
            }}
            style={[controls.row, { minHeight: 42 }]}
          >
            <Icon name="refresh-cw" color={colors.muted} size={19} />
            <Text style={{ flex: 1, color: colors.text, fontSize: 16 }}>Повтор</Text>
            <Text style={{ color: colors.muted, fontSize: 15 }}>{repeats[values.repeat]}</Text>
            <Icon name="chevron-right" rotate={chooseRepeat ? -90 : 90} color={colors.muted} size={17} />
          </Pressable>
          {chooseRepeat && (
            <View style={controls.wrap}>
              {(Object.keys(repeats) as Repeat[]).map((repeat) => (
                <Choice
                  key={repeat}
                  label={repeats[repeat]}
                  selected={repeat === values.repeat}
                  colors={colors}
                  testID={"repeat-" + repeat}
                  onPress={() => {
                    change({ repeat, until: undefined, weekdays: undefined });
                    setChooseRepeat(false);
                  }}
                />
              ))}
            </View>
          )}
          {["weekly", "fortnightly"].includes(values.repeat) && (
            <View style={{ gap: 7 }}>
              <Text style={{ color: colors.muted, fontSize: 13 }}>Дни недели</Text>
              <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 3 }}>
                {[1, 2, 3, 4, 5, 6, 0].map((day) => {
                  const start = dateFromKey(values.date).getDay();
                  const days = new Set((values.weekdays || String(start)).split(""));
                  const selected = days.has(String(day));
                  const label = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"][day];
                  return (
                    <Pressable
                      key={day}
                      accessibilityLabel={label}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      {...webA11y({ pressed: selected })}
                      onPress={() => {
                        if (selected) days.delete(String(day));
                        else days.add(String(day));
                        change({ weekdays: days.size ? [...days].sort().join("") : undefined });
                      }}
                      style={{
                        backgroundColor: selected ? colors.limeSoft : colors.tool,
                        flex: 1,
                        minHeight: 40,
                        alignItems: "center",
                        justifyContent: "center",
                        borderRadius: 11,
                      }}
                    >
                      <Text
                        style={{ fontWeight: selected ? "700" : "400", fontSize: 14, color: colors.text }}
                      >
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}
          {values.repeat !== "none" &&
            (values.until ? (
              <>
                <Text style={{ color: colors.muted, fontSize: 13 }}>Повторять до</Text>
                <DateChoice
                  prefix="until"
                  colors={colors}
                  value={values.until}
                  allowClear
                  onChange={(until) => change({ until: until || undefined })}
                />
                {values.until < values.date && (
                  <Text style={{ color: colors.danger }}>Конец серии раньше первой встречи.</Text>
                )}
              </>
            ) : (
              <Action
                icon="calendar"
                colors={colors}
                label="Указать конец серии"
                onPress={() => change({ until: addDays(values.date, values.repeat === "yearly" ? 730 : 90) })}
              />
            ))}
        </>
      )}
      {child && <Text style={{ color: colors.muted }}>Изменится только эта встреча.</Text>}
      {child && editSeries && (
        <Action
          label="Изменить расписание серии"
          testID="edit-series"
          colors={colors}
          icon="calendar"
          onPress={editSeries}
        />
      )}
      {removingSeries && (
        <Text style={{ color: colors.muted }}>
          Расписание серии изменится. Уже открытые встречи сохранят свои даты и заметки.
        </Text>
      )}
      {!event &&
        (more ? (
          <Field
            colors={colors}
            draft
            value={values.agenda}
            onChangeText={(agenda) => change({ agenda })}
            style={{ minHeight: 82, maxHeight: 160, textAlignVertical: "top" }}
            autoFocus
            multiline
            placeholder="Что обсудить?"
            accessibilityLabel="Повестка"
            testID="meeting-agenda"
          />
        ) : (
          <Action
            label="Добавить повестку"
            icon="plus"
            colors={colors}
            testID="meeting-add-agenda"
            onPress={() => setMore(true)}
          />
        ))}
      {unschedule &&
        (confirm ? (
          <Action
            label="Убрать из календаря"
            detail="Заметка и запись останутся в библиотеке."
            danger
            icon="check"
            colors={colors}
            testID="confirm-unschedule"
            onPress={() => submit(unschedule)}
          />
        ) : (
          <Action
            label={removingSeries ? "Убрать расписание серии" : "Убрать из календаря"}
            danger
            icon="minus"
            colors={colors}
            testID="meeting-unschedule"
            onPress={() => setConfirm(true)}
          />
        ))}
    </Sheet>
  );
}

export function OccurrenceSheet({
  event, colors, index, repository, close, onOpen,
}: {
  event: Event;
  colors: AppColors;
  index: AgendaIndex;
  repository: NotesRepository;
  onOpen: OpenSource;
  close: () => void;
}) {
  const [series, setSeries] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  if (event.calendar) {
    const item = index.on(event.date).find((row) => row.rootId === event.rootId && row.calendar);
    const calendar = item?.calendar;
    if (!calendar || !item) return (
      <Sheet colors={colors} title="Календарь" close={close}>
        <Text style={{ color: colors.muted }}>Встреча изменилась. Открой расписание ещё раз.</Text>
      </Sheet>
    );
    const link = webLink(calendar.url);
    const from = new Date(calendar.start);
    const until = new Date(calendar.end - (calendar.allDay ? 1 : 0));
    const when = (point: Date, showDay: boolean) => [
      showDay && dayLabel(localDateKey(point)), !calendar.allDay && localTime(point),
    ].filter(Boolean).join(" · ");
    const sameDay = localDateKey(from) === localDateKey(until);
    return (
      <Sheet colors={colors} title="Календарь" close={close}>
        <Text style={{ color: colors.text, fontSize: 19, lineHeight: 25, fontWeight: "600" }}>{item.title}</Text>
        <Text style={{ color: colors.text, fontSize: 16, lineHeight: 22 }}>
          {when(from, true) + (calendar.allDay && sameDay ? " · Весь день" : " — " + when(until, !sameDay))}
        </Text>
        <Text style={[controls.caption, { color: colors.muted }]}>{calendar.name}</Text>
        {link && <LinkChoices links={[link]} colors={colors} testID="calendar-url" />}
        {!calendar.noteId && (
          <Text style={{ color: colors.muted, fontSize: 14, lineHeight: 20 }}>
            В заметку попадут название и время встречи. Событие в календаре останется без изменений.
          </Text>
        )}
        {unavailable && <Text accessibilityRole="alert" style={{ color: colors.danger }}>
          Не удалось открыть заметку. Проверь корзину и доступное место.
        </Text>}
        <Action colors={colors} primary icon={calendar.noteId ? "arrow-up-right" : "plus"}
          testID={calendar.noteId ? "calendar-open-note" : "calendar-add-note"}
          label={calendar.noteId ? "Открыть заметку" : "Создать заметку"}
          onPress={() => {
            const id = calendar.noteId ?? item.rootId;
            if (!calendar.noteId) {
              try {
                if (!repository.importNotes([calendarNote(item)])) return setUnavailable(true);
              } catch { return setUnavailable(true); }
            }
            close();
            onOpen(id, calendar.meetingId ? { meetingId: calendar.meetingId } : undefined);
          }}
        />
      </Sheet>
    );
  }
  if (!event.virtual && event.repeat !== "none" && !series) {
    return (
      <Sheet colors={colors} title="Первая встреча серии" close={close}>
        <Text style={{ color: colors.text, fontSize: 17, fontWeight: "600" }}>{event.title}</Text>
        <Text style={{ color: colors.muted, fontSize: 16, lineHeight: 23 }}>
          Эта встреча задаёт расписание серии. Уже открытые встречи сохранят свои даты и заметки.
        </Text>
        <DialogActions colors={colors} cancel={close}>
          <Action colors={colors} icon="calendar" label="Изменить расписание серии"
            testID="edit-series" onPress={() => setSeries(true)} />
        </DialogActions>
      </Sheet>
    );
  }
  return (
    <MeetingSheet
      index={index}
      colors={colors}
      date={event.date}
      event={occurrenceDraft(event)}
      close={close}
      save={(draft) => {
        if (!repository.editOccurrence(event, draft, series)) return false;
        close();
        return true;
      }}
    />
  );
}

export function DayActions({ colors, disabled, date, onCreate, quickTask }: {
  colors: AppColors;
  disabled: boolean;
  date: string;
  onCreate: () => void;
  quickTask?: () => void;
}) {
  const desktop = useDesktop();
  if (!quickTask) return (
    <IconButton name="plus" compact={desktop} label="Добавить встречу" testID={"add-meeting-" + date}
      colors={colors} disabled={disabled} onPress={onCreate} />
  );
  return (
    <View style={[controls.row, { flexShrink: 1, flexWrap: "wrap", justifyContent: "flex-end", gap: 5 }]}>
      {quickTask && (
        <Pressable accessibilityRole="button" accessibilityLabel="Добавить задачу" testID={"add-task-" + date}
          disabled={disabled} onPress={quickTask}
          style={({ pressed }) => [styles.add, { opacity: pressed ? 0.6 : 1 }]}>
          <Icon name="plus" size={17} color={colors.accent} />
          <Text style={{ color: colors.accent, fontSize: 14, fontWeight: "600" }}>Задача</Text>
        </Pressable>
      )}
      <Pressable accessibilityRole="button" accessibilityLabel="Добавить встречу" testID={"add-meeting-" + date}
        disabled={disabled} onPress={onCreate}
        style={({ pressed }) => [styles.add, { opacity: pressed ? 0.6 : 1 }]}>
        <Icon name="plus" size={17} color={colors.accent} />
        <Text style={{ color: colors.accent, fontSize: 14, fontWeight: "600" }}>
          Встреча
        </Text>
      </Pressable>
    </View>
  );
}

export function DayAgenda({
  events,
  colors,
  onOpen,
  onEdit,
  onCreate,
  disabled,
  date,
  quickTask,
  showEmpty = false,
  limit = 2,
  inPlan = false,
}: {
  events: Event[];
  colors: AppColors;
  onEdit: (event: Event) => void;
  onOpen: (event: Event) => void;
  onCreate: () => void;
  disabled: boolean;
  date: string;
  quickTask?: () => void;
  showEmpty?: boolean;
  limit?: number;
  inPlan?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(() => localTime());
  const today = localDateKey();
  const live = !disabled && events.length > 0 && today === date;
  useEffect(() => {
    if (!live) return;
    const update = () => setNow(localTime());
    update();
    const timer = setInterval(update, 15000);
    return () => clearInterval(timer);
  }, [live]);
  const desktop = useDesktop();
  const shown = expanded ? events : dailyAgenda(events, limit, today, now);
  const title = (
    <Text numberOfLines={1} style={{ color: colors.text, fontSize: desktop ? 15 : 18, fontWeight: "600", flexShrink: 1 }}>
      {quickTask && !events.length ? "План" : "Встречи"}
    </Text>
  );
  return (
    <View style={{ gap: 3, marginTop: inPlan ? 5 : 0 }}>
      {!inPlan && <View style={[controls.row, { minHeight: desktop ? 35 : 44, justifyContent: "space-between" }]}>
        {events.length > limit ? (
          <Pressable testID={"all-meetings-" + date} accessibilityRole="button"
            accessibilityLabel={expanded ? "Свернуть встречи" : "Все встречи · " + events.length}
            accessibilityState={{ expanded }} {...webA11y({ expanded })}
            disabled={disabled} onPress={() => setExpanded(value => !value)}
            style={({ pressed }) => [controls.row, { minHeight: desktop ? 34 : 44, gap: 5, flexShrink: 1, opacity: pressed ? .6 : 1 }]}>
            {title}
            <Text style={{ color: colors.muted, fontSize: 13 }}>{events.length}</Text>
            <Icon name="chevron-right" color={colors.muted} size={15} rotate={expanded ? -90 : 90} />
          </Pressable>
        ) : title}
        <DayActions {...{ colors, disabled, date, onCreate, quickTask }} />
      </View>}
      {showEmpty && !events.length && (
        <Text style={{ color: colors.muted, fontSize: 15, paddingVertical: 4 }}>День свободен</Text>
      )}
      {shown.map((item) => {
        const current = happeningNow(item, today, now);
        return (
          <EventActions
            key={item.rootId + item.occurrence}
            event={item}
            colors={colors}
            disabled={disabled}
            open={() => onOpen(item)}
            menu={() => onEdit(item)}
          >
            {(control) => (
              <Pressable
                {...control}
                testID={"event-" + item.rootId + "-" + item.occurrence}
                disabled={disabled}
                accessibilityLabel={(allDay(item) ? "Весь день" : item.time) + " " + item.title}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.event,
                  { backgroundColor: current ? colors.limeSoft : desktop ? "transparent" : colors.surface, opacity: pressed ? 0.65 : 1 },
                  desktop && { paddingHorizontal: 0, gap: 8, minHeight: 47, paddingVertical: 5, marginBottom: 0 },
                ]}
              >
                <View style={{ gap: 1, width: desktop ? 44 : 52 }}>
                  <Text
                    style={{ color: colors.text, fontVariant: ["tabular-nums"], fontSize: desktop ? 14 : 16, fontWeight: "600" }}
                  >
                    {allDay(item) ? "Весь" : item.time}
                  </Text>
                  <Text style={{ color: colors.muted, fontVariant: ["tabular-nums"], fontSize: 12 }}>
                    {allDay(item) ? "день" : endsAt(item)}
                  </Text>
                </View>
                <View
                  style={{
                    width: 3,
                    height: 34,
                    borderRadius: 3,
                    backgroundColor: current ? colors.accent : colors.send,
                  }}
                />
                <View style={{ flex: 1, gap: 3 }}>
                  <Text
                    numberOfLines={2}
                    style={{ color: colors.text, fontSize: desktop ? 14 : 16, fontWeight: "500", lineHeight: desktop ? 19 : 21 }}
                  >
                    {item.title}
                  </Text>
                  {(item.calendar || item.repeat !== "none" || item.note.id !== item.rootId || current) && (
                    <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 12 }}>
                      {item.calendar ? (current ? "Сейчас · " : "") + item.calendar.name :
                        current ? "Сейчас" : item.note.id !== item.rootId ? "Встреча серии" : repeats[item.repeat]}
                    </Text>
                  )}
                </View>
                {!desktop && <Icon name="chevron-right" size={18} color={colors.muted} />}
              </Pressable>
            )}
          </EventActions>
        );
      })}
    </View>
  );
}

export function MeetingContext({
  note,
  colors,
  agenda,
  repository,
  onOpen,
  onDay,
  edit,
}: {
  note: Note;
  colors: AppColors;
  agenda: AgendaIndex;
  repository: NotesRepository;
  onOpen: (id: string) => void;
  onDay: (day: string) => void;
  edit: (event: Event) => void;
}) {
  const { width } = useWindowDimensions();
  const [pastOpen, setPastOpen] = useState(false);
  const current = eventForNote(note);
  const [linksOpen, setLinksOpen] = useState(false);
  const original =
    current && current.rootId !== note.id ? agenda.series.get(current.rootId)?.note : undefined;
  const links = useMemo(
    () => (current ? documentLinks(note.content, original?.content) : []),
    [note.content, original?.content, !!current],
  );
  if (!current) return null;
  const prev = agenda.nearby(current, -1);
  const next = agenda.nearby(current, 1);
  const history = agenda.before(current);
  const previousWithNotes = history[0];
  const past = previousWithNotes || prev;
  const compact = width < 470 && !!(links.length || (past && next));
  const condensed = width < 366 && compact;
  const date = condensed
    ? current.date.slice(5).split("-").reverse().join(".")
    : dayLabel(current.date).replace(/ \d{4}$/, "");
  const time = allDay(current) ? "Весь день" : current.time;
  const brief = past && !past.virtual ? meetingBrief(past.note) : null;
  const open = (slot: Event) => {
    const id = repository.openOccurrence(slot);
    if (id) onOpen(id);
  };
  return (
    <View style={[styles.context, { borderColor: colors.line }]}>
      <View style={[controls.row, { gap: 4 }]}>
        <Pressable
          onPress={() => edit(current)}
          accessibilityRole="button"
          accessibilityLabel="Изменить встречу"
          testID="edit-event"
          style={{ flex: 1, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 7 }}
        >
          {!condensed && <Icon name="calendar" color={colors.muted} size={17} />}
          <View
            style={{
              flexShrink: 1,
              flexDirection: compact ? "column" : "row",
              alignItems: "flex-start",
              gap: compact ? 0 : 4,
            }}
          >
            <Text
              testID="meeting-context-date"
              numberOfLines={1}
              style={{
                fontSize: compact ? 13 : 14,
                color: compact ? colors.muted : colors.text,
                fontWeight: "500",
              }}
            >
              {date}
            </Text>
            <Text
              testID="meeting-context-time"
              numberOfLines={1}
              style={{ fontSize: 14, color: colors.text, fontWeight: "500", fontVariant: ["tabular-nums"] }}
            >
              {compact ? time : "· " + time}
            </Text>
          </View>
          {!condensed && <Icon name="chevron-right" rotate={90} color={colors.muted} size={15} />}
        </Pressable>
        {!!links.length && (
          <IconButton
            name="link2"
            label="Ссылки встречи"
            colors={colors}
            testID="meeting-links"
            onPress={() => {
              Keyboard.dismiss();
              setLinksOpen(true);
            }}
          />
        )}
        {past && (
          <IconButton
            name="history"
            label="Прошлая встреча"
            colors={colors}
            active={pastOpen}
            testID="previous-meeting"
            onPress={() => {
              Keyboard.dismiss();
              setPastOpen((v) => !v);
            }}
          />
        )}
        {next && (
          <Choice
            colors={colors}
            label="Следующая"
            icon={condensed ? undefined : "arrow-up-right"}
            testID="next-meeting"
            onPress={() => open(next)}
          />
        )}
        {!next && (
          <IconButton
            name="inbox"
            label="Открыть день встречи"
            colors={colors}
            onPress={() => onDay(current.date)}
          />
        )}
      </View>
      {linksOpen && (
        <Sheet colors={colors} title="Ссылки встречи" close={() => setLinksOpen(false)}>
          <LinkChoices colors={colors} links={links} testID="meeting-url" details />
          {original && (
            <Text style={{ color: colors.muted }}>
              Здесь собраны ссылки из текущей и первой встречи серии.
            </Text>
          )}
          {!links.length && <Text style={{ color: colors.muted }}>Ссылок больше нет.</Text>}
        </Sheet>
      )}
      {past && pastOpen && (
        <ScrollView testID="previous-brief" style={{ maxHeight: 180 }} keyboardShouldPersistTaps="handled">
          <View style={{ gap: 6, paddingBottom: 11 }}>
            <Text style={{ fontWeight: "600", color: colors.muted, fontSize: 13 }}>
              Прошлая встреча · {dayLabel(past.date)}
            </Text>
            <Text selectable style={{ fontSize: 15, lineHeight: 21, color: colors.text }}>
              {brief?.summary || "Итогов пока нет"}
            </Text>
            {Boolean(brief?.next) && (
              <Text selectable style={{ fontSize: 15, lineHeight: 21, color: colors.text }}>
                {"К обсуждению\n" + brief!.next}
              </Text>
            )}
            <View style={controls.wrap}>
              <Choice
                testID="open-previous-meeting"
                label="Открыть"
                icon="arrow-up-right"
                colors={colors}
                onPress={() => open(past)}
              />
              {prev && prev.date !== past.date && (
                <Choice label={dayLabel(prev.date)} colors={colors} onPress={() => open(prev)} />
              )}
              <Choice label="К дню" icon="inbox" colors={colors} onPress={() => onDay(current.date)} />
            </View>
            {history.slice(1, 8).map((item) => (
              <Action
                key={item.occurrence}
                label={dayLabel(item.date)}
                icon="history"
                colors={colors}
                detail={meetingBrief(item.note).summary.slice(0, 120) || item.title}
                onPress={() => open(item)}
              />
            ))}
          </View>
        </ScrollView>
      )}
    </View>
  );
}

export function Upcoming({
  index,
  date,
  colors,
  onOpen,
  onEdit,
  onDay,
}: {
  index: AgendaIndex;
  date: string;
  colors: AppColors;
  onEdit: (event: Event) => void;
  onOpen: (event: Event) => void;
  onDay: (day: string) => void;
}) {
  const items = Array.from({ length: 7 }, (_, i) => index.on(addDays(date, i + 1))).flat();
  if (!items.length) return null;
  return (
    <View style={{ gap: 5, marginTop: 20 }}>
      <Text style={{ color: colors.muted, fontSize: 14, fontWeight: "600", marginBottom: 6 }}>
        В ближайшие 7 дней
      </Text>
      {items.slice(0, 6).map((item) => (
        <EventActions
          key={item.rootId + item.occurrence}
          event={item}
          colors={colors}
          open={() => onOpen(item)}
          menu={() => onEdit(item)}
        >
          {(control) => (
            <Pressable
              {...control}
              accessibilityRole="button"
              style={({ pressed }) => [controls.row, { minHeight: 46, opacity: pressed ? 0.6 : 1 }]}
            >
              <Text style={{ fontVariant: ["tabular-nums"], fontSize: 13, color: colors.muted, width: 80 }}>
                {dayLabel(item.date).replace(/ \d{4}$/, "") + "\n" + (allDay(item) ? "Весь день" : item.time)}
              </Text>
              <Text numberOfLines={2} style={{ flex: 1, color: colors.text, fontSize: 15, lineHeight: 20 }}>
                {item.title}
              </Text>
            </Pressable>
          )}
        </EventActions>
      ))}
      {items.length > 6 && (
        <Choice label={"Ещё " + (items.length - 6)} colors={colors} onPress={() => onDay(items[6].date)} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  add: { flexDirection: "row", alignItems: "center", gap: 3, minHeight: 44, paddingHorizontal: 2 },
  event: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 50,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginBottom: 3,
  },
  context: {
    width: "100%",
    maxWidth: 820,
    alignSelf: "center",
    paddingHorizontal: 17,
    paddingVertical: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});

const shortDay = new Intl.DateTimeFormat("ru", { weekday: "short", day: "numeric", month: "long" });
export function WeekAgenda({
  index,
  counts,
  day,
  colors,
  onDay,
  onOpen,
  onEdit,
  add,
  close,
}: {
  index: AgendaIndex;
  counts: Map<string, number>;
  day: string;
  colors: AppColors;
  onDay: (date: string) => void;
  onEdit: (event: Event) => void;
  onOpen: (item: Event) => void;
  add: (date: string) => void;
  close: () => void;
}) {
  const [start, setStart] = useState(day);
  const { width } = useWindowDimensions();
  const desktop = useDesktop();
  const timetable = desktop && width >= 720;
  useDismissSwipe(start);
  const month = start.slice(0, 7);
  useEffect(() => {
    index.browseCalendar?.(month);
    return () => index.browseCalendar?.();
  }, [month, index.browseCalendar]);
  const today = localDateKey();
  function label(date: string) {
    const value = shortDay.format(dateFromKey(date));
    return value[0].toUpperCase() + value.slice(1);
  }
  return (
    <Sheet
      colors={colors}
      close={close}
      title="Расписание"
      desktopWidth={timetable ? 980 : undefined}
      footer={
        <View style={[controls.row, { justifyContent: "space-between" }]}>
          <IconButton
            name="chevron-right"
            style={{ transform: [{ rotate: "180deg" }] }}
            colors={colors}
            compact={desktop} label="На неделю назад"
            testID="week-back"
            onPress={() => setStart(addDays(start, -7))}
          />
          <Choice label="С сегодняшнего дня" colors={colors} onPress={() => setStart(today)} />
          <IconButton
            name="chevron-right"
            compact={desktop} label="На неделю вперёд"
            colors={colors}
            testID="week-forward"
            onPress={() => setStart(addDays(start, 7))}
          />
        </View>
      }
    >
      {Array.from({ length: 7 }, (_, i) => addDays(start, i)).map((date) => {
        const events = index.on(date);
        const tasks = counts.get(date);
        const plus = (
          <IconButton label={"Назначить встречу · " + label(date)} colors={colors} name="plus"
            compact={desktop} testID={"week-add-" + date} onPress={() => add(date)} />
        );
        return (
          <View key={date} style={[{ gap: 4, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth,
            borderColor: colors.line }, timetable && { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 60 }]}>
            <View style={[controls.row, timetable && { width: 185 }]}>
              <Pressable testID={"week-day-" + date} onPress={() => onDay(date)}
                accessibilityRole="button"
                style={({ pressed }) => ({ flex: 1, minHeight: 44, justifyContent: "center", gap: 3, opacity: pressed ? .6 : 1 })}>
                <Text style={{ fontWeight: "600", fontSize: desktop ? 15 : 16, color: date === today ? colors.accent : colors.text }}>
                  {(date === today ? "Сегодня · " : "") + label(date)}
                </Text>
                {Boolean(tasks) && (
                  <Text style={{ color: colors.muted, fontSize: 13 }}>Открытых задач · {tasks}</Text>
                )}
              </Pressable>
              {!timetable && plus}
            </View>
            <View style={[{ gap: 5 }, timetable && { flex: 1, flexDirection: "row", flexWrap: "wrap" }]}>
              {events.map(item => (
                <View key={item.rootId + item.occurrence}
                  style={timetable && { width: events.length > 1 && width >= 900 ? "49%" : "100%" }}>
                  <EventActions event={item} colors={colors} open={() => onOpen(item)} menu={() => onEdit(item)}>
                    {(control) => (
                      <Pressable {...control} accessibilityRole="button"
                        testID={"week-event-" + item.rootId + "-" + item.occurrence}
                        style={({ pressed }) => [controls.row, {
                          minHeight: 46, backgroundColor: pressed ? colors.line : colors.tool, paddingVertical: 8,
                          paddingHorizontal: 12, borderRadius: desktop ? 8 : 12,
                        }]}>
                        <Text style={{ fontVariant: ["tabular-nums"], fontSize: 13, color: colors.muted, width: 61 }}>
                          {allDay(item) ? "Весь день" : item.time + "\n" + endsAt(item)}
                        </Text>
                        <Text style={{ flex: 1, fontSize: desktop ? 14 : 16, color: colors.text, lineHeight: 20 }} numberOfLines={2}>
                          {item.title}
                        </Text>
                        {!desktop && <Icon name="chevron-right" size={16} color={colors.muted} />}
                      </Pressable>
                    )}
                  </EventActions>
                </View>
              ))}
            </View>
            {timetable && plus}
          </View>
        );
      })}
    </Sheet>
  );
}
