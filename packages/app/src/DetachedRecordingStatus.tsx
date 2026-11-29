import { useEffect, useMemo, useState } from "react";
import { AppState, NativeModules, Text, View } from "react-native";
import { nativeRecordingDriver } from "./native-recording";
import { appColors } from "./theme";
import { audioTime, type AudioRecording } from "./recording-types";
import { IconButton } from "./Ui";

/** A session expiring must not hide the Stop button for an ongoing native file. */
export function DetachedRecordingStatus({ dark }: { dark: boolean }) {
  const driver = useMemo(
    () => (NativeModules.DPAudioRecorder ? nativeRecordingDriver() : null),
    [],
  );
  const [active, setActive] = useState<AudioRecording | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const colors = appColors(dark);
  useEffect(() => {
    if (!driver) return;
    let alive = true;
    const refresh = () => {
      void driver
        .getState()
        .then((state) => {
          if (alive) setActive(state.recording);
        })
        .catch(() => {});
    };
    refresh();
    const stop = driver.subscribe(refresh);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => {
      alive = false;
      stop();
      appState.remove();
    };
  }, [driver]);
  useEffect(() => {
    if (!active || !driver) return;
    const timer = setInterval(() => {
      if (AppState.currentState === "active")
        void driver
          .getState()
          .then((state) => setActive(state.recording))
          .catch(() => {});
    }, 1000);
    return () => clearInterval(timer);
  }, [Boolean(active), driver]);
  if (!driver || (!active && !notice)) return null;
  return (
    <View
      testID="detached-recording-status"
      style={{
        padding: 12,
        borderTopWidth: 1,
        borderColor: colors.line,
        backgroundColor: colors.surface,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
      }}
    >
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.text, fontSize: 14 }}>
          {active
            ? `Запись продолжается · ${audioTime(active.durationMs)}`
            : notice}
        </Text>
        {active && (
          <Text style={{ color: colors.muted, fontSize: 12, marginTop: 3 }}>
            Аудио сохранится на устройстве до входа в аккаунт
          </Text>
        )}
      </View>
      <IconButton
        name={active ? "square" : "x"}
        label={active ? "Остановить и сохранить запись" : "Закрыть уведомление"}
        colors={colors}
        style={active ? { backgroundColor: colors.lime } : {}}
        iconColor={active ? colors.onLime : colors.text}
        onPress={() => {
          if (!active) {
            setNotice(null);
            return;
          }
          void driver
            .stop()
            .then(() => {
              setActive(null);
              setNotice(
                "Аудио сохранено на устройстве. Войди в тот же аккаунт, чтобы добавить его в заметки.",
              );
            })
            .catch(() =>
              setNotice("Не удалось остановить запись. Повтори попытку."),
            );
        }}
      />
    </View>
  );
}
