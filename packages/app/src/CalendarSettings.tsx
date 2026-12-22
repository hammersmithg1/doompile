import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator, AppState, Linking, NativeEventEmitter, NativeModules,
  Platform, Pressable, StyleSheet, Switch, Text, View,
} from "react-native";
import { Action, controls, Sheet } from "./Controls";
import { Icon } from "./Ui";
import type { AppColors } from "./theme";
import type { NotesRepository } from "./repository";
import type { DailySessionStore } from "./drafts";
import { CalendarSync } from "./calendar-sync";
import { calendarProjection } from "./calendar-events";
import type { AgendaIndex } from "./agenda";
import type { Note } from "./model";

const noSubscription = () => () => {};
const noSnapshot = () => undefined;

export function useCalendar(
  repository: NotesRepository, session: DailySessionStore,
  agenda: AgendaIndex, notes: Note[], ready: boolean, synced: boolean,
) {
  const sync = useMemo(() => {
    if (Platform.OS === "web" || !NativeModules.DPCalendar) return;
    if (!synced && !repository.key.startsWith("doompile:v2:https://preview.invalid:calendar:")) return;
    return new CalendarSync(repository, NativeModules.DPCalendar);
  }, [repository, synced]);
  const state = useSyncExternalStore(sync?.subscribe ?? noSubscription,
    sync?.getSnapshot ?? noSnapshot, noSnapshot);

  useEffect(() => {
    if (!sync) return;
    const show = () => sync.showMonth(session.getSnapshot().date.slice(0, 7));
    show();
    const stop = sync.start();
    const follow = session.subscribe(show);
    const foreground = AppState.addEventListener("change", (status) => {
      if (status === "active") void sync.refresh();
    });
    return () => { stop(); follow(); foreground.remove(); };
  }, [sync, session]);
  useEffect(() => {
    if (ready && sync) void sync.ready();
  }, [sync, ready]);
  useEffect(() => {
    if (!sync || !state?.enabled) return;
    let timer: ReturnType<typeof setTimeout>;
    const changes = new NativeEventEmitter(NativeModules.DPCalendar)
      .addListener("DoompileCalendarChanged", () => {
        clearTimeout(timer);
        timer = setTimeout(() => void sync.refresh(), 350);
      });
    return () => { clearTimeout(timer); changes.remove(); };
  }, [sync, state?.enabled]);

  const combined = useMemo(() => sync && state?.enabled && !state.denied
    ? { ...calendarProjection(agenda, notes, state, state.extra), browseCalendar: sync.browseCalendar }
    : agenda, [agenda, notes, sync, state?.events, state?.start, state?.end, state?.extra, state?.enabled, state?.denied]);
  return { agenda: combined, sync };
}

export function CalendarSettings({ sync, colors }: { sync: CalendarSync; colors: AppColors }) {
  const [open, setOpen] = useState(false);
  const state = useSyncExternalStore(sync.subscribe, sync.getSnapshot, sync.getSnapshot);
  const { enabled, loading, calendars, target, titles, denied, error } = state;
  const selected = calendars.find((calendar) => calendar.id === target);
  const [settingsFailed, setSettingsFailed] = useState(false);
  const status = denied ? "Нет доступа" : error ? "Проверь настройки" : !enabled
    ? "Выключен" : selected ? selected.title : "Только просмотр";
  const caption = [controls.caption, { color: colors.muted }];
  const receipt = state.saved && !error ? "Встреча добавлена в календарь" : undefined;
  const option = (title: string, id?: string, source?: string, index?: number) => (
    <Pressable key={id ?? "view"} accessibilityRole="radio"
      accessibilityLabel={[title, source, id && id === target && receipt].filter(Boolean).join(" · ")}
      accessibilityState={{ checked: id === target, disabled: loading }}
      disabled={loading} testID={"calendar-target-" + (index ?? "none")}
      onPress={() => { if (id !== target) void sync.select(id); }}
      style={({ pressed }) => [styles.row, { opacity: pressed ? 0.6 : 1 }]}>
      <View style={styles.text}>
        <Text style={{ color: colors.text, fontSize: 16 }}>{title}</Text>
        {!!source && <Text style={caption}>{source}</Text>}
      </View>
      {id === target && <Icon name="check" color={colors.accent} size={20} />}
    </Pressable>
  );

  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={"Календарь · " + status}
        testID="calendar-settings" onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.row, { opacity: pressed ? 0.55 : 1 }]}>
        <Icon name="calendar" color={colors.text} />
        <View style={styles.text}>
          <Text style={{ color: colors.text, fontSize: 17 }}>Календарь</Text>
          <Text numberOfLines={1} style={{ color: error || denied ? colors.danger : colors.muted, fontSize: 13 }}>{status}</Text>
        </View>
        {loading ? <ActivityIndicator size="small" color={colors.muted} /> :
          <Icon name="chevron-right" color={colors.muted} size={18} />}
      </Pressable>
      {open && (
        <Sheet colors={colors} title="Календарь" close={() => setOpen(false)}>
          {denied ? (
            <>
              <Text style={[styles.info, { color: colors.text }]}>
                Для просмотра встреч разреши Doompile полный доступ к календарям в настройках устройства.
              </Text>
              {Platform.OS === "ios" && !settingsFailed ? (
                <Action colors={colors} label="Открыть настройки" icon="arrow-up-right"
                  onPress={() => void Linking.openSettings().catch(() => setSettingsFailed(true))} />
              ) : (
                <Text style={caption}>Настройки → Конфиденциальность и безопасность → Календари</Text>
              )}
              <Action colors={colors} label="Проверить доступ" disabled={loading} onPress={sync.connect} />
            </>
          ) : state.disconnectFailed ? (
            <Action colors={colors} label="Повторить отключение" testID="calendar-disconnect"
              disabled={loading} onPress={sync.disconnect} />
          ) : !enabled ? (
            <>
              <Text style={[styles.info, { color: colors.text }]}>
                Показывать встречи из календарей этого устройства в Daily и расписании на неделю.
              </Text>
              <Text style={caption}>
                Для чтения встреч нужен полный доступ. События останутся на устройстве, пока ты сам не создашь по ним заметки.
                После подключения можно выбрать, куда добавлять новые встречи.
              </Text>
              <Action colors={colors} label={loading ? "Подключаем…" : "Подключить календарь"} primary icon="calendar"
                testID="calendar-connect" disabled={loading} onPress={sync.connect} />
            </>
          ) : (
            <>
              <Text style={[styles.info, { color: colors.text }]}>
                {selected || !calendars.length
                  ? "В расписании видны события этого устройства. Заметки о них создаются по запросу."
                  : "События уже видны в расписании. Если выберешь календарь для записи, в нём появятся время и ссылка на каждую новую встречу."}
              </Text>
              <Text style={caption}>Куда добавлять новые планы и записи с этого устройства</Text>
              <View>
                {option("Только просмотр")}
                {calendars.map((calendar, i) => option(calendar.title, calendar.id, calendar.source, i))}
              </View>
              {!calendars.length && <Text style={caption}>На устройстве нет календарей с правом записи.</Text>}
              {selected && (
                <>
                  <View style={styles.row}>
                    <Text style={{ flex: 1, color: colors.text, fontSize: 16 }}>Передавать названия</Text>
                    <Switch testID="calendar-titles" accessibilityLabel="Передавать названия"
                      disabled={loading} value={titles} onValueChange={(value) => void sync.select(target, value)}
                      trackColor={{ false: colors.line, true: colors.accent }} thumbColor={colors.text} />
                  </View>
                  <Text style={caption}>
                    Всем с доступом к календарю будут видны время, {titles ? "название" : "подпись «Встреча»"} и ссылка на встречу.
                    Текст и аудио останутся в Doompile. Удалять события можно в календаре.
                  </Text>
                  {receipt && (
                    <Text testID="calendar-saved" accessibilityLiveRegion="polite" style={[controls.caption, { color: colors.accent }]}>
                      {receipt}
                    </Text>
                  )}
                </>
              )}
            </>
          )}
          {!!error && (
            <>
              <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text>
              {enabled && <Action colors={colors} label="Повторить" disabled={loading} icon="refresh-cw" onPress={sync.refresh} />}
            </>
          )}
          {(enabled || denied) && (
            <Action colors={colors} label="Отключить календарь" testID="calendar-disconnect"
              disabled={loading} onPress={sync.disconnect} />
          )}
        </Sheet>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 14, alignItems: "center", minHeight: 50, paddingVertical: 5 },
  text: { flex: 1, gap: 3 },
  info: { fontSize: 16, lineHeight: 22 },
});
