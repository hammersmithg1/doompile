import { useEffect, useId, useRef, useState } from "react";
import {
  Animated,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { AppColors } from "./theme";
import { haptic, Icon, IconButton, webA11y } from "./Ui";
import { audioTime } from "./recording-types";
import {
  minimumVoiceDuration,
  type RecordingController,
  type RecordingSnapshot,
} from "./recordings";
import { useReducedMotion } from "./useReducedMotion";

export function RecordingMicrophone({
  controller,
  state,
  date,
  colors,
  disabled,
  desktop = false,
}: {
  controller: RecordingController | null;
  state: RecordingSnapshot;
  date: string;
  colors: AppColors;
  disabled?: boolean;
  desktop?: boolean;
}) {
  const gesture = useRef<{
    holding: boolean;
    x: number;
    y: number;
    locking?: Promise<boolean>;
    cancelled: boolean;
    pressedAt?: number;
    pressedWall?: number;
  }>({ holding: false, x: 0, y: 0, cancelled: false });
  const translate = useRef(new Animated.Value(0)).current;
  const [holding, setHolding] = useState(false);
  const statusId = useId();
  const phaseText =
    state.phase === "starting"
      ? "Запускается микрофон"
      : state.phase === "saving"
        ? "Сохраняется запись"
        : state.active
          ? "Идёт запись"
          : "Готов к записи";
  const reduced = useReducedMotion();
  const current = useRef({ controller, state, date, disabled });
  current.current = { controller, state, date, disabled };
  const busy =
    disabled ||
    !controller ||
    Boolean(state.active?.kind === "meeting") ||
    state.phase === "saving";
  const begin = (x: number, y: number, timestamp: number) => {
    const value = current.current;
    if (
      !value.controller ||
      value.disabled ||
      value.state.active ||
      value.state.phase !== "idle"
    )
      return;
    Keyboard.dismiss();
    gesture.current = {
      holding: true,
      x,
      y,
      cancelled: false,
      pressedAt: timestamp,
      pressedWall: Date.now(),
    };
    setHolding(true);
    void value.controller
      .start({ kind: "voice", dailyDate: value.date })
      .then(() => {
        if (value.controller?.getSnapshot().active) haptic();
      });
  };
  const release = (timestamp?: number) => {
    const g = gesture.current;
    if (!g.holding) return;
    g.holding = false;
    setHolding(false);
    if (reduced) translate.setValue(0);
    else
      Animated.spring(translate, {
        toValue: 0,
        useNativeDriver: false,
        damping: 22,
        stiffness: 260,
      }).start();
    if (g.cancelled) return;
    if (g.locking)
      void g.locking.then((locked) => {
        if (!locked) void current.current.controller?.finish();
      });
    else if (
      (timestamp === undefined
        ? Date.now() - (g.pressedWall ?? Date.now())
        : timestamp - (g.pressedAt ?? timestamp)) < minimumVoiceDuration
    )
      // A quick physical tap stays accidental even when permission or durable
      // recorder startup takes longer than the audio-duration threshold.
      void current.current.controller?.cancel();
    else void current.current.controller?.finish();
  };
  const cancel = () => {
    if (!gesture.current.holding) return;
    gesture.current.cancelled = true;
    gesture.current.holding = false;
    setHolding(false);
    translate.setValue(0);
    void current.current.controller?.cancel();
  };
  useEffect(
    () => () => {
      // Leaving Daily during an unlatched hold sends the captured voice once.
      if (gesture.current.holding) release();
    },
    [],
  );
  const accessibleStart = () => {
    if (!busy) void controller?.start({ kind: "meeting", dailyDate: date });
  };
  const keyboard =
    Platform.OS === "web"
      ? {
          tabIndex: busy ? (-1 as const) : (0 as const),
          "aria-describedby": statusId,
          onKeyDown: (event: {
            key: string;
            repeat: boolean;
            preventDefault(): void;
          }) => {
            if ((event.key === "Enter" || event.key === " ") && !event.repeat) {
              event.preventDefault();
              accessibleStart();
            }
            if (event.key === "Escape") {
              event.preventDefault();
              cancel();
            }
          },
        }
      : {};
  return (
    <View style={{ position: "relative", zIndex: holding ? 40 : 1 }}>
      {Platform.OS === "web" && (
        <Text
          nativeID={statusId}
          {...webA11y({ hidden: true })}
          style={{
            position: "absolute",
            width: 1,
            height: 1,
            overflow: "hidden",
            opacity: 0,
          }}
        >
          {phaseText}
        </Text>
      )}
      {holding && (
        <View
          pointerEvents="none"
          testID="meeting-lock-hint"
          style={[
            styles.lockHint,
            { backgroundColor: colors.surface, borderColor: colors.line },
          ]}
        >
          <Icon
            name={
              state.active?.kind === "meeting" ? "lock-keyhole" : "arrow-up"
            }
            color={colors.text}
            size={20}
          />
          <Text
            style={{ color: colors.muted, fontSize: 11, textAlign: "center" }}
          >
            {state.active?.kind === "meeting" ? "Встреча" : "Встреча ↑"}
          </Text>
        </View>
      )}
      <Animated.View style={{ transform: [{ translateY: translate }] }}>
        <View
          testID="record-microphone"
          accessible
          accessibilityRole="button"
          accessibilityLabel="Записать голосовое сообщение"
          accessibilityHint="Удерживай для записи, отпусти для отправки. Сдвинь вверх для записи встречи. Двойное касание начинает встречу."
          accessibilityState={{ disabled: Boolean(busy) }}
          {...webA11y({ disabled: Boolean(busy) })}
          accessibilityValue={{ text: phaseText }}
          {...keyboard}
          onAccessibilityTap={accessibleStart}
          onStartShouldSetResponder={() => !busy}
          onResponderGrant={(event) =>
            begin(
              event.nativeEvent.pageX,
              event.nativeEvent.pageY,
              event.timeStamp,
            )
          }
          onResponderMove={(event) => {
            const g = gesture.current;
            if (!g.holding || g.cancelled) return;
            const dy = event.nativeEvent.pageY - g.y;
            const dx = event.nativeEvent.pageX - g.x;
            translate.setValue(Math.max(-80, Math.min(0, dy)));
            if (dy <= -72 && !g.locking) {
              g.locking =
                current.current.controller?.lockMeeting().then((locked) => {
                  if (locked) haptic();
                  return locked;
                }) ?? Promise.resolve(false);
            } else if (dx <= -100 && !g.locking) cancel();
          }}
          onResponderRelease={(event) => release(event.timeStamp)}
          onResponderTerminationRequest={() => !gesture.current.holding}
          onResponderTerminate={() => {
            // A successful lock survives interruptions of the original touch.
            if (gesture.current.locking) release();
            else cancel();
          }}
          style={[
            styles.microphone,
            {
              width: desktop ? 36 : 44,
              height: desktop ? 36 : 44,
              borderRadius: desktop ? 8 : 22,
              backgroundColor: colors.lime,
              opacity: busy ? 0.45 : 1,
            },
            Platform.OS === "web" &&
              ({
                touchAction: "none",
                userSelect: "none",
                cursor: busy ? "default" : "pointer",
              } as never),
          ]}
        >
          <Icon
            name={
              holding && state.active?.kind === "meeting"
                ? "lock-keyhole"
                : "mic"
            }
            color={colors.onLime}
            size={22}
          />
        </View>
      </Animated.View>
    </View>
  );
}

export function VoiceRecordingHint({
  state,
  colors,
  onCancel,
}: {
  state: RecordingSnapshot;
  colors: AppColors;
  onCancel: () => void;
}) {
  return (
    <View testID="voice-recording-state" style={styles.voiceHint}>
      <View style={[styles.dot, { backgroundColor: colors.danger }]} />
      <Text
        style={{
          color: colors.text,
          fontSize: 16,
          fontVariant: ["tabular-nums"],
        }}
      >
        {state.phase === "starting"
          ? "Микрофон…"
          : audioTime(state.active?.durationMs ?? 0)}
      </Text>
      <Text
        numberOfLines={2}
        style={{ color: colors.muted, fontSize: 12, flex: 1 }}
      >
        Вверх — встреча{"\n"}Влево — отмена
      </Text>
      <IconButton
        name="x"
        label="Отменить голосовое сообщение"
        colors={colors}
        onPress={onCancel}
        testID="cancel-voice"
      />
    </View>
  );
}

export function RecordingStatus({
  controller,
  state,
  colors,
}: {
  controller: RecordingController | null;
  state: RecordingSnapshot;
  colors: AppColors;
}) {
  if (!controller) return null;
  const recording = state.active?.kind === "meeting" ? state.active : null;
  if (recording || state.phase === "saving")
    return (
      <View
        testID="meeting-recording-bar"
        style={[
          styles.bar,
          { backgroundColor: colors.surface, borderColor: colors.line },
        ]}
      >
        <View style={[styles.dot, { backgroundColor: colors.danger }]} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: colors.text, fontSize: 14, fontWeight: "600" }}>
            {state.phase === "saving" ? "Сохраняем запись…" : "Запись встречи"}
          </Text>
          <Text style={{ color: colors.muted, fontSize: 11 }}>
            {state.phase === "saving"
              ? "Аудио остаётся на устройстве"
              : Platform.OS === "web"
                ? "В браузере оставь экран открытым"
                : "Можно заблокировать экран"}
          </Text>
        </View>
        <Text
          testID="meeting-duration"
          style={{
            color: colors.text,
            fontSize: 15,
            fontVariant: ["tabular-nums"],
          }}
        >
          {audioTime(recording?.durationMs ?? 0)}
        </Text>
        <IconButton
          name="square"
          label="Остановить и сохранить встречу"
          testID="stop-meeting"
          disabled={state.phase === "saving"}
          colors={colors}
          iconColor={colors.onLime}
          style={{ backgroundColor: colors.lime }}
          onPress={() => {
            haptic();
            void controller.finish();
          }}
        />
      </View>
    );
  const unassigned = state.unassigned[0];
  const error = state.error || state.recoveryError || state.uploadError;
  if (!error && !unassigned && !state.recentNoteId) return null;
  return (
    <View
      testID="recording-result"
      style={[
        styles.bar,
        {
          backgroundColor: colors.surface,
          borderColor: error ? colors.danger : colors.line,
        },
      ]}
    >
      <Icon
        name={error ? "mic" : unassigned ? "download" : "calendar"}
        color={error ? colors.danger : colors.text}
        size={20}
      />
      <Text
        accessibilityRole={error ? "alert" : undefined}
        style={{ flex: 1, minWidth: 0, color: colors.text, fontSize: 13 }}
      >
        {error ||
          (unassigned
            ? "Запись с часов готова. Добавить в этот аккаунт?"
            : "Встреча сохранена")}
      </Text>
      {error && state.retained?.[0] && (
        <IconButton
          name="arrow-down-to-line"
          label="Сохранить исходный аудиофайл"
          testID="export-recording"
          colors={colors}
          onPress={() => {
            void controller.exportRecording(state.retained![0].id);
          }}
        />
      )}
      <Pressable
        testID={
          error
            ? "retry-recording"
            : unassigned
              ? "claim-watch-recording"
              : "open-recorded-meeting"
        }
        accessibilityRole="button"
        style={styles.action}
        onPress={() => {
          if (error) void controller.retry();
          else if (unassigned) void controller.claim(unassigned.id);
          else controller.openRecent();
        }}
      >
        <Text style={{ color: colors.text, fontSize: 13, fontWeight: "600" }}>
          {error ? "Повторить" : unassigned ? "Добавить" : "Открыть"}
        </Text>
      </Pressable>
      {!unassigned && (
        <IconButton
          colors={colors}
          name="x"
          label="Закрыть уведомление о записи"
          onPress={() => controller.dismissError()}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  microphone: { alignItems: "center", justifyContent: "center" },
  lockHint: {
    position: "absolute",
    width: 72,
    height: 76,
    bottom: 110,
    left: -14,
    borderRadius: 30,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  voiceHint: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 16,
  },
  bar: {
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    minHeight: 64,
  },
  action: { minHeight: 44, paddingHorizontal: 5, justifyContent: "center" },
});
