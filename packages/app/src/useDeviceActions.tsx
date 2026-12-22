import { useEffect, useRef, useState } from "react";
import { AppState, Linking, NativeEventEmitter, NativeModules, Platform, Text, View } from "react-native";
import { Action, Choice, controls, Sheet } from "./Controls";
import { captureLink, meetingAlerts, type AlertTime, type MeetingAlert } from "./reminders";
import type { Storage } from "./model";
import type { AgendaIndex } from "./agenda";
import type { AppColors } from "./theme";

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
export function useDeviceActions(ready: boolean, open: (action: string, text?: string) => void) {
  const navigate = useRef(open);
  navigate.current = open;
  const [incoming, setIncoming] = useState("");
  useEffect(() => {
    if (!ready) return;
    if (Platform.OS === "web") {
      const shortcut = (event: KeyboardEvent) => {
        if (
          !(event.metaKey || event.ctrlKey) ||
          event.altKey ||
          event.repeat ||
          event.defaultPrevented ||
          document.querySelector('[aria-modal="true"]')
        )
          return;
        const key = event.code;
        if (!event.shiftKey && key === "KeyK") {
          event.preventDefault();
          navigate.current("search");
        }
        if (event.shiftKey && key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          navigate.current("capture");
        }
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
  async function select(value: AlertTime | null) {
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
      setError("");
      refresh((v) => v + 1);
    } catch {
      setError("Не удалось сохранить настройку. Попробуй ещё раз.");
    } finally {
      setBusy(false);
    }
  }
  return (colors: AppColors) =>
    inbox ? (
      <View style={{ marginTop: 25, gap: 10 }}>
        <Text style={{ color: colors.muted, fontSize: 13 }}>Напоминания о встречах</Text>
        <View style={controls.wrap}>
          {[null, ...options].map((value) => (
            <Choice
              key={String(value)}
              label={label(value)}
              colors={colors}
              selected={(lead ?? null) === value}
              disabled={busy || (available && lead === undefined)}
              onPress={() => void select(value)}
              testID={"alerts-" + value}
            />
          ))}
        </View>
        <Text style={[controls.caption, { color: colors.muted }]}>
          Только на этом устройстве. В уведомлении видно время встречи. При открытии обновляются ближайшие 48
          напоминаний на 90 дней вперёд. События на весь день пропускаются.
        </Text>
        {Boolean(error) && (
          <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 14 }}>
            {error}
          </Text>
        )}
      </View>
    ) : null;
}
