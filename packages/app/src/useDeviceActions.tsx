import { createContext, useEffect, useRef, useState } from "react";
import { AppState, Linking, NativeEventEmitter, NativeModules, Platform, Text, View } from "react-native";
import { Action, DialogActions, controls, Sheet } from "./Controls";
import { Pressable, Icon } from "./Ui";
import { SettingsRow } from "./SettingsRow";
import { captureLink, meetingAlerts, type AlertTime, type MeetingAlert } from "./reminders";
import type { Storage } from "./model";
import type { AgendaIndex } from "./agenda";
import type { AppColors } from "./theme";
import { webShortcut, type Shortcuts, type WebShortcut } from "../../editor/src/workspace-shortcuts";

export const WorkspaceShortcut = createContext<((action: WebShortcut) => void) | null>(null);

const inbox = Platform.OS === "web" ? undefined : NativeModules.DPInbox;
const options: AlertTime[] = [0, 5, 10, 15, 30];
const label = (lead: AlertTime | null) =>
  lead === null ? "Выключены" : lead === 0 ? "В начале" : "За " + lead + " мин";
let queue: Promise<unknown> = Promise.resolve();
function replaceAlerts(alerts: MeetingAlert[]) {
  const work = queue.then(() => inbox.replaceAlerts(alerts) as Promise<boolean>);
  queue = work.catch(() => false);
  return work;
}
export function clearDeviceAlerts() {
  if (inbox) void replaceAlerts([]).catch(() => {});
}

/** Don't attach a second event observer while the navigation bar animates. */
export function useDeviceActions(ready: boolean, open: (action: string, text?: string) => void, shortcuts?: Shortcuts) {
  const navigate = useRef(open);
  navigate.current = open;
  const keys = useRef(shortcuts);
  keys.current = shortcuts;
  const [incoming, setIncoming] = useState("");
  useEffect(() => {
    if (!ready) return;
    if (Platform.OS === "web") {
      const shortcut = (event: KeyboardEvent) => {
        const action = webShortcut(event, window.innerWidth >= 900, keys.current);
        if (!action || document.querySelector('[aria-modal="true"]')) return;
        event.preventDefault();
        event.stopPropagation();
        navigate.current(action);
      };
      document.addEventListener("keydown", shortcut, true);
      return () => document.removeEventListener("keydown", shortcut, true);
    }
    let alive = true;
    const link = (url: string | null) => {
      const value = captureLink(url);
      if (!alive) return;
      if (value === null) {
        if (url && url.length < 512) navigate.current("link:" + url);
        return;
      }
      if (value) setIncoming(value);
      else navigate.current("capture");
    };
    void Linking.getInitialURL()
      .then(link)
      .catch(() => {});
    const links = Linking.addEventListener("url", (event) => link(event.url));
    const actions =
      inbox &&
      new NativeEventEmitter(inbox).addListener("DoompileOpenInbox", (action) => navigate.current(action));
    return () => {
      alive = false;
      links.remove();
      actions?.remove();
    };
  }, [ready]);
  return (colors: AppColors) =>
    incoming ? (
      <Sheet
        title="Добавить в инбокс"
        colors={colors}
        close={() => setIncoming("")}
        footer={
          <DialogActions colors={colors} cancel={() => setIncoming("")} mobileCancel={false}>
            <Action
              label="Вставить в черновик"
              icon="plus"
              primary
              colors={colors}
              onPress={() => {
                navigate.current("capture", incoming);
                setIncoming("");
              }}
            />
          </DialogActions>
        }
      >
        <Text selectable style={{ color: colors.text, fontSize: 16, lineHeight: 22 }}>
          {incoming}
        </Text>
        <Text style={{ color: colors.muted, fontSize: 14 }}>
          Текст из ссылки появится в конце черновика за сегодня. Отправить его можно вручную.
        </Text>
      </Sheet>
    ) : null;
}

export function useMeetingAlerts(
  storage: Storage,
  key: string,
  enabled: boolean,
  agenda: AgendaIndex,
  ready: boolean,
) {
  const available = Boolean(inbox && enabled);
  const [lead, setLead] = useState<AlertTime | null | undefined>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [generation, refresh] = useState(0);
  const last = useRef("");
  const preference = "doompile:alerts:" + key;
  useEffect(() => {
    if (!available) return;
    let alive = true;
    void storage.getItem(preference).then(
      (raw) => {
        if (!alive) return;
        setLead(options.find((value) => raw === String(value)) ?? null);
      },
      () => {
        if (alive) setError("Не удалось прочитать настройки напоминаний.");
      },
    );
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        last.current = "";
        refresh((v) => v + 1);
      }
    });
    return () => {
      alive = false;
      listener.remove();
    };
  }, [available, preference, storage]);
  const denied = "Разреши уведомления Doompile в настройках устройства.";
  useEffect(() => {
    if (!available || lead === undefined || !ready) return;
    let alive = true;
    const timer = setTimeout(
      () => {
        const items = lead === null ? [] : meetingAlerts(agenda, lead);
        const signature = JSON.stringify([lead, items]);
        if (last.current === signature) return;
        void replaceAlerts(items).then(
          (allowed) => {
            if (!alive) return;
            last.current = signature;
            setError(lead !== null && !allowed ? denied : "");
          },
          () => {
            if (alive) setError("Не удалось запланировать напоминания. Открой приложение ещё раз.");
          },
        );
      },
      lead === null ? 0 : 450,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [available, agenda, lead, generation, ready]);
  async function select(value: AlertTime | null, close: () => void) {
    if (!available) {
      setError("Настройка доступна после входа.");
      return;
    }
    setBusy(true);
    try {
      if (value !== null && !(await inbox.requestAlerts())) {
        setError(denied);
        return;
      }
      await storage.setItem(preference, String(value));
      last.current = "";
      setLead(value);
      close();
      setError("");
      refresh((v) => v + 1);
    } catch {
      setError("Не удалось сохранить настройку. Попробуй ещё раз.");
    } finally {
      setBusy(false);
    }
  }
  return (colors: AppColors) => inbox ? (
    <ReminderSettings colors={colors} error={error} lead={lead}
      loading={available && lead === undefined} busy={busy} select={select} />
  ) : null;
}

function ReminderSettings({ colors, error, lead, loading, busy, select }: {
  colors: AppColors;
  error: string;
  lead?: AlertTime | null;
  loading: boolean;
  busy: boolean;
  select: (value: AlertTime | null, close: () => void) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <SettingsRow colors={colors} label="Напоминания" tile="alerts" icon="history" testID="settings-alerts"
        value={error ? "Проверить" : loading ? "…" : label(lead ?? null)}
        alert={!!error} onPress={() => setOpen(true)} />
      {open && (
        <Sheet colors={colors} title="Напоминания о встречах" close={close}>
          <View>
            {[null, ...options].map(value => (
              <Pressable key={String(value)} testID={"alerts-" + value}
                accessibilityRole="radio" accessibilityLabel={label(value)}
                accessibilityState={{ checked: (lead ?? null) === value, disabled: busy || loading }}
                disabled={busy || loading} onPress={() => void select(value, close)}
                style={({ pressed }) => [controls.row, {
                  minHeight: 46, opacity: pressed || busy || loading ? .55 : 1,
                }]}>
                <Text style={{ flex: 1, color: colors.text, fontSize: 17 }}>{label(value)}</Text>
                {(lead ?? null) === value && <Icon name="check" color={colors.accent} size={20} />}
              </Pressable>
            ))}
          </View>
          <Text style={[controls.caption, { color: colors.muted }]}>
            Уведомления приходят только на это устройство. В них видно время встречи.
            Напоминания действуют для ближайших 48 встреч на 90 дней вперёд, кроме событий на весь день.
          </Text>
          {!!error && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text>}
        </Sheet>
      )}
    </>
  );
}
