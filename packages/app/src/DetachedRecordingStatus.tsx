import { useEffect, useMemo, useRef, useState } from "react";
import { AppState, NativeModules, Text, View } from "react-native";
import { nativeRecordingDriver } from "./native-recording";
import { appColors } from "./theme";
import { audioTime, type AudioRecording } from "./recording-types";
import { minimumVoiceDuration } from "./recordings";
import { IconButton } from "./Ui";

type Notice = { text: string; warning?: boolean };
const unconfirmed = "Не удалось подтвердить сохранение аудио. Войди в тот же аккаунт, чтобы проверить запись.";
function stopNotice(file: AudioRecording): Notice {
  if (file.playable !== true || !(file.bytes && file.bytes > 0) || file.status === "recording")
    return { warning: true, text: unconfirmed };
  if (file.status === "interrupted")
    return { warning: true, text: "Запись прервана. Часть аудио сохранена на устройстве. Войди в тот же аккаунт." };
  if (file.kind === "voice" && file.durationMs < minimumVoiceDuration)
    return { warning: true, text: "Голосовое слишком короткое. Оно не попадёт в заметки." };
  return { text: "Аудио сохранено на устройстве. Войди в тот же аккаунт, чтобы добавить его в заметки." };
}

/** A session expiring must not hide the Stop button for an ongoing native file. */
export function DetachedRecordingStatus({ dark }: { dark: boolean }) {
  const driver = useMemo(
    () => (NativeModules.DPAudioRecorder ? nativeRecordingDriver() : null),
    [],
  );
  const [active, setActive] = useState<AudioRecording | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [saving, setSaving] = useState(false);
  const stopping = useRef(false);
  const request = useRef(0);
  const activeId = active?.id;
  const colors = appColors(dark);
  useEffect(() => {
    if (!driver) return;
    const refresh = () => {
      if (stopping.current) return;
      const current = ++request.current;
      void driver
        .getState()
        .then(({ recording }) => {
          if (current !== request.current) return;
          if (recording && recording.id !== activeId) setNotice(null);
          setActive(recording);
        })
        .catch(() => {});
    };
    refresh();
    const stop = driver.subscribe(refresh);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    const timer = activeId && setInterval(() => {
      if (AppState.currentState === "active") refresh();
    }, 1000);
    return () => {
      request.current++;
      stop();
      appState.remove();
      if (timer) clearInterval(timer);
    };
  }, [activeId, driver]);
  if (!driver || (!active && !notice)) return null;
  const stop = async () => {
    if (!active) {
      setNotice(null);
      return;
    }
    if (stopping.current) return;
    stopping.current = true;
    request.current++;
    setSaving(true);
    setNotice(null);
    try {
      const file = await driver.stop();
      setActive(null);
      setNotice(stopNotice(file));
    } catch {
      // Persistence can fail after the microphone has already stopped.
      const state = await driver.getState().catch(() => undefined);
      if (state) setActive(state.recording);
      setNotice({ warning: true, text: state?.recording === null
        ? unconfirmed
        : "Не удалось остановить запись. Повтори попытку." });
    } finally {
      stopping.current = false;
      setSaving(false);
    }
  };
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
        <Text accessibilityRole={!active && notice?.warning ? "alert" : undefined}
          style={{ color: !active && notice?.warning ? colors.danger : colors.text, fontSize: 14 }}>
          {saving ? "Сохраняю запись…" : active
            ? `${active.paused ? "Запись на паузе" : "Запись продолжается"} · ${audioTime(active.durationMs)}`
            : notice?.text}
        </Text>
        {active && (
          <Text accessibilityRole={notice?.warning ? "alert" : undefined}
            style={{ color: notice?.warning ? colors.danger : colors.muted, fontSize: 12, marginTop: 3 }}>
            {notice?.text ?? "После остановки войди в тот же аккаунт, чтобы добавить аудио в заметки."}
          </Text>
        )}
      </View>
      <IconButton
        name={active ? "square" : "x"}
        label={active ? "Остановить и сохранить запись" : "Закрыть уведомление"}
        colors={colors}
        style={active ? { backgroundColor: colors.lime } : {}}
        iconColor={active ? colors.onLime : colors.text}
        disabled={saving}
        onPress={stop}
      />
    </View>
  );
}
