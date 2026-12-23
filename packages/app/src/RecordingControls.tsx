import { useEffect, useId, useRef, useState } from "react";
import {
  Animated,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  Text,
  View,
} from "react-native";
import type { AppColors } from "./theme";
import { haptic, hint, Icon, IconButton, useDesktop, webA11y } from "./Ui";
import { audioTime } from "./recording-types";
import { minimumVoiceDuration, type RecordingController, type RecordingSnapshot } from "./recordings";
import { Action, Sheet } from "./Controls";
import { useReducedMotion } from "./useReducedMotion";

export function RecordingMicrophone({
  controller,
  state,
  date,
  colors,
  disabled,
  onTip,
}: {
  controller: RecordingController | null;
  state: RecordingSnapshot;
  date: string;
  colors: AppColors;
  disabled?: boolean;
  onTip: (show: boolean) => void;
}) {
  const gesture = useRef<{
    holding: boolean;
    x: number;
    y: number;
    cancelled: boolean;
    pressedAt?: number;
    pressedTick: number;
  }>({ holding: false, x: 0, y: 0, cancelled: false, pressedTick: 0 });
  const [translate] = useState(() => new Animated.ValueXY());
  const [holding, setHolding] = useState(false);
  const statusId = useId();
  const phaseText =
    state.phase === "starting"
      ? "Запускается микрофон"
      : state.phase === "saving"
        ? "Сохраняется запись"
        : state.active?.paused
          ? "Запись на паузе"
          : state.active ? "Идёт запись" : "Готов к записи";
  const desktop = useDesktop();
  const reduced = useReducedMotion();
  const current = useRef({ controller, state, date, disabled });
  current.current = { controller, state, date, disabled };
  const busy =
    disabled || !controller || Boolean(state.active?.kind === "meeting") || state.phase === "saving";
  const begin = (x: number, y: number, timestamp: number) => {
    const value = current.current;
    if (!value.controller || value.disabled || value.state.active || value.state.phase !== "idle") return;
    onTip(false);
    Keyboard.dismiss();
    gesture.current = {
      holding: true,
      x,
      y,
      cancelled: false,
      pressedAt: timestamp,
      pressedTick: performance.now(),
    };
    setHolding(true);
    void value.controller.start({ kind: "voice", dailyDate: value.date }, true).then(() => {
      if (value.controller?.getSnapshot().active) haptic();
    });
  };
  const release = (timestamp?: number) => {
    const g = gesture.current;
    if (!g.holding) return;
    g.holding = false;
    setHolding(false);
    if (reduced) translate.setValue({ x: 0, y: 0 });
    else
      Animated.spring(translate, {
        toValue: { x: 0, y: 0 },
        useNativeDriver: false,
        damping: 22,
        stiffness: 260,
      }).start();
    if (g.cancelled) return;
    const heldFor = timestamp !== undefined && g.pressedAt !== undefined
      ? timestamp - g.pressedAt
      : performance.now() - g.pressedTick;
    if (heldFor < minimumVoiceDuration) {
      // A quick physical tap stays accidental even when permission or durable
      // recorder startup takes longer than the audio-duration threshold.
      void current.current.controller?.cancel();
      onTip(true);
    } else void current.current.controller?.finish();
  };
  const cancel = () => {
    if (!gesture.current.holding) return;
    gesture.current.cancelled = true;
    gesture.current.holding = false;
    setHolding(false);
    translate.setValue({ x: 0, y: 0 });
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
    if (!busy) void controller?.start({ kind: "voice", dailyDate: date });
  };
  if (desktop) {
    // A mouse click starts a hands-free draft. Only the explicit send
    // command publishes it, even if the pointer leaves the window.
    const unavailable = busy || state.phase === "starting" || !!state.active;
    return (
      <View>
        {Platform.OS === "web" && <Text nativeID={statusId} {...webA11y({ hidden: true })}
          style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", opacity: 0 }}>{phaseText}</Text>}
        <Pressable {...hint("Записать голосовое сообщение")} testID="record-microphone"
          accessibilityRole="button" accessibilityLabel="Записать голосовое сообщение"
          accessibilityHint="Запись начнётся по щелчку. Отправьте или отмените её, когда закончите."
          accessibilityValue={{ text: phaseText }} disabled={unavailable}
          accessibilityState={{ disabled: !!unavailable }} {...webA11y({ disabled: !!unavailable })}
          {...(Platform.OS === "web" ? { "aria-describedby": statusId } : {})}
          onPress={accessibleStart}
          style={({ pressed }) => ({ width: 44, height: 44, alignItems: "center", justifyContent: "center",
            opacity: unavailable ? .45 : pressed ? .65 : 1 })}>
          <View style={{ width: 35, height: 35, borderRadius: 9, backgroundColor: colors.tool,
            alignItems: "center", justifyContent: "center" }}>
            <Icon name="mic" size={19} color={colors.text} />
          </View>
        </Pressable>
      </View>
    );
  }
  const keyboard =
    Platform.OS === "web"
      ? {
          tabIndex: busy ? (-1 as const) : (0 as const),
          "aria-describedby": statusId,
          onKeyDown: (event: { key: string; repeat: boolean; preventDefault(): void }) => {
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
          style={[styles.lockHint, { backgroundColor: colors.surface, borderColor: colors.line }]}
        >
          <Icon name="lock-keyhole" color={colors.text} size={18} />
          <Icon name="chevron-right" rotate={-90} color={colors.muted} size={17} />
        </View>
      )}
      <Animated.View style={{ transform: translate.getTranslateTransform() }}>
        {holding && <View pointerEvents="none" style={[styles.halo, { backgroundColor: colors.limeSoft }]} />}
        <View
          testID="record-microphone"
          accessible
          accessibilityRole="button"
          accessibilityLabel="Записать голосовое сообщение"
          accessibilityHint="Удерживай и отпусти для отправки. Вверх — закрепить, влево — отменить. Двойное касание начинает запись без удержания."
          accessibilityState={{ disabled: Boolean(busy) }}
          {...webA11y({ disabled: Boolean(busy) })}
          accessibilityValue={{ text: phaseText }}
          {...keyboard}
          onAccessibilityTap={accessibleStart}
          onStartShouldSetResponder={() => !busy}
          onResponderGrant={(event) =>
            begin(event.nativeEvent.pageX, event.nativeEvent.pageY, event.timeStamp)
          }
          onResponderMove={(event) => {
            const g = gesture.current;
            if (!g.holding || g.cancelled) return;
            const dy = event.nativeEvent.pageY - g.y;
            const dx = event.nativeEvent.pageX - g.x;
            if (!reduced)
              translate.setValue({ y: Math.max(-65, Math.min(0, dy)), x: Math.max(-65, Math.min(0, dx)) });
            if (dy <= -72 && -dy > -dx) {
              g.holding = false;
              setHolding(false);
              translate.setValue({ x: 0, y: 0 });
              haptic();
              current.current.controller?.lockVoice();
            } else if (dx <= -94) cancel();
          }}
          onResponderRelease={(event) => release(event.timeStamp)}
          onResponderTerminationRequest={() => !gesture.current.holding}
          onResponderTerminate={cancel}
          style={[
            styles.microphone,
            {
              width: 44,
              height: 44,
              borderRadius: 22,
              backgroundColor: holding ? colors.lime : colors.text,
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
          <Icon name="mic" color={holding ? colors.onLime : colors.background} size={22} />
        </View>
      </Animated.View>
    </View>
  );
}

/** Sample the microphone locally. Meter changes never rerender the editor,
 * navigation or feed. No samples are requested while paused. */
function Meter({
  controller,
  state,
  colors,
}: {
  controller: RecordingController | null;
  state: RecordingSnapshot;
  colors: AppColors;
}) {
  const id = state.active?.id;
  const paused = state.active?.paused;
  const reduced = useReducedMotion();
  const [bars, setBars] = useState<number[]>([]);
  const [slots, setSlots] = useState(18);
  useEffect(() => {
    if (!id || !controller || paused) return;
    let live = true;
    let next: ReturnType<typeof setTimeout>;
    const sample = async () => {
      const level = await controller.level(id);
      if (!live) return;
      if (!reduced) setBars((old) => [...old.slice(-63), level]);
      next = setTimeout(sample, reduced ? 180 : 90);
    };
    void sample();
    return () => {
      live = false;
      clearTimeout(next);
    };
  }, [controller, id, paused, reduced]);
  return (
    <View
      style={styles.meter}
      pointerEvents="none"
      onLayout={({ nativeEvent: { layout } }) =>
        setSlots(Math.max(6, Math.min(64, Math.floor(layout.width / 4))))
      }
    >
      {Array.from({ length: slots }, (_, i) => (
        <View
          key={i}
          style={{
            borderRadius: 2,
            flex: 1,
            maxWidth: 3,
            minWidth: 1,
            height: 3 + (bars[bars.length - slots + i] ?? 0) * 22,
            opacity: 0.45 + (i * 0.55) / slots,
            backgroundColor: paused ? colors.muted : colors.accent,
          }}
        />
      ))}
    </View>
  );
}

function Timer({ state, colors }: { state: RecordingSnapshot; colors: AppColors }) {
  const paused = state.active?.paused;
  const duration = audioTime(state.active?.durationMs ?? 0);
  return (
    // Fabric on macOS exposes a labelled View to AppKit. A standalone
    // paragraph renders but has no corresponding accessibility element.
    <View style={styles.time} accessible accessibilityLabel={duration} testID="meeting-duration">
      <View style={[styles.dot, { backgroundColor: paused ? colors.muted : colors.danger }]} />
      <Text accessible={false}
        style={{ color: colors.text, fontSize: 15, fontWeight: "500", fontVariant: ["tabular-nums"] }}
      >
        {duration}
      </Text>
    </View>
  );
}

export function VoiceRecordingHint({
  state,
  colors,
  controller,
}: {
  state: RecordingSnapshot;
  colors: AppColors;
  controller: RecordingController | null;
}) {
  return (
    <View testID="voice-recording-state" style={styles.voiceHint}>
      <Timer state={state} colors={colors} />
      <Meter controller={controller} state={state} colors={colors} />
      <View style={styles.direction}>
        <Icon name="chevron-right" rotate={180} size={16} color={colors.muted} />
        <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 14 }}>
          {state.phase === "starting" ? "Запуск…" : "Отмена"}
        </Text>
      </View>
    </View>
  );
}

export const hasTransport = (state: RecordingSnapshot) =>
  state.phase === "saving" || (!state.held && (!!state.active || state.phase === "starting"));

function Transport({
  controller,
  state,
  colors,
  inMeeting,
}: {
  inMeeting: boolean;
  controller: RecordingController;
  state: RecordingSnapshot;
  colors: AppColors;
}) {
  const [confirm, setConfirm] = useState(false);
  const { width, fontScale } = useWindowDimensions();
  const desktop = useDesktop();
  const narrow = width < 390 || fontScale > 1.1;
  const recording = state.active;
  const meeting = (recording?.kind ?? state.startingKind) === "meeting";
  const paused = recording?.paused;
  const busy = state.phase !== "recording" || !!state.changing;
  const saving = state.phase === "saving";
  const stacked = (narrow && !inMeeting) || fontScale > 1.18;
  const mode = (meeting ? "Встреча" : "Голосовое") + (paused ? "\nПауза" : "");
  const clock = (
    <View style={styles.clock}>
      <View testID="recording-mode" accessible accessibilityLabel={mode} accessibilityLiveRegion="polite">
        <Text accessible={false} style={{ color: colors.muted, fontSize: 12, fontWeight: "500" }}>
          {mode}
        </Text>
      </View>
      <Timer state={state} colors={colors} />
    </View>
  );
  const pause = (
    <IconButton
      compact={desktop} name={paused ? "play" : "pause"}
      colors={colors}
      label={paused ? "Продолжить запись" : "Приостановить запись"}
      testID={paused ? "resume-recording" : "pause-recording"}
      disabled={busy}
      onPress={() => void controller.setPaused(!paused)}
    />
  );
  const meter = <Meter controller={controller} state={state} colors={colors} />;
  return (
    <View style={[styles.transportWrap, desktop && styles.desktopTransport]}>
      <View
        testID={meeting ? "meeting-recording-bar" : "locked-voice"}
        style={[styles.bar, desktop && styles.desktopBar, { backgroundColor: colors.surface, borderColor: colors.line }]}
      >
        {saving || !recording ? (
          <Text
            accessibilityLiveRegion="polite"
            style={{ paddingHorizontal: 14, color: colors.muted, fontSize: 15 }}
          >
            {saving ? "Сохраняю запись…" : "Подключаю микрофон…"}
          </Text>
        ) : (
          <>
            {stacked && (
              <View style={[styles.transportRow, styles.transportStack]}>
                {clock}
                {meter}
                {pause}
              </View>
            )}
            <View style={[styles.transportRow, desktop && { gap: 7 }]}>
              <IconButton
                compact={desktop} name="trash2"
                colors={colors}
                iconColor={colors.danger}
                label={meeting ? "Отменить запись встречи" : "Отменить голосовое сообщение"}
                testID={meeting ? "cancel-meeting" : "cancel-voice"}
                disabled={busy}
                onPress={() =>
                  meeting || recording.durationMs >= 30000 ? setConfirm(true) : void controller.cancel()
                }
              />
              {!stacked && clock}
              {!stacked && meter}
              {!inMeeting && (
                <Pressable
                  testID={meeting ? "open-live-meeting" : "voice-to-meeting"}
                  accessibilityRole="button"
                  accessibilityLabel={meeting ? "К заметкам встречи" : "Сделать встречей"}
                  disabled={busy}
                  style={({ pressed }) => [styles.modeButton, desktop && { minHeight: 34 }, { opacity: pressed || busy ? 0.65 : 1 }]}
                  onPress={() => (meeting ? controller.openActiveMeeting() : void controller.lockMeeting())}
                >
                  <View
                    style={[
                      styles.modeChip, desktop && { borderRadius: 8, minHeight: 32, paddingHorizontal: 10 },
                      { backgroundColor: colors.tool },
                      { justifyContent: "center" },
                    ]}
                  >
                    {width >= 475 && <Icon name={meeting ? "square-pen" : "calendar"} color={colors.text} size={16} />}
                    <Text style={[styles.mode, { color: colors.text }]}>
                      {meeting ? "Заметки" : "Сделать встречей"}
                    </Text>
                  </View>
                </Pressable>
              )}
              {!stacked && pause}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={meeting ? "Остановить и сохранить встречу" : "Отправить голосовое сообщение"}
                testID={meeting ? "stop-meeting" : "send-voice"}
                disabled={busy}
                style={({ pressed }) => [styles.finish, desktop && { minHeight: 34, minWidth: 34, borderRadius: 9 }, { backgroundColor: colors.lime, opacity: pressed || busy ? 0.6 : 1 }]}
                onPress={() => {
                  haptic();
                  void controller.finish();
                }}
              >
                <Icon name={meeting ? "square" : "arrow-up"} size={meeting ? 15 : desktop ? 17 : 21} color={colors.onLime} />
                {(meeting || (desktop && width >= 840)) &&
                  <Text style={[styles.mode, { color: colors.onLime }]}>{meeting ? "Сохранить" : "Отправить"}</Text>}
              </Pressable>
            </View>
          </>
        )}
      </View>
      {!!state.error && recording && (
        <Text accessibilityRole="alert" style={{ color: colors.danger }}>
          {state.error}
        </Text>
      )}
      {confirm && (
        <Sheet colors={colors} title="Удалить запись?" close={() => setConfirm(false)}>
          <Text style={{ color: colors.muted }}>
            Это аудио нельзя будет восстановить. Текст заметки сохранится.
          </Text>
          <Action
            colors={colors}
            label="Удалить запись"
            danger
            icon="trash2"
            testID="discard-recording"
            onPress={() => {
              setConfirm(false);
              void controller.cancel();
            }}
          />
          <Action colors={colors} label="Продолжить" onPress={() => setConfirm(false)} />
        </Sheet>
      )}
    </View>
  );
}

export function RecordingStatus({
  selectedId,
  controller,
  state,
  colors,
}: {
  selectedId?: string | null;
  controller: RecordingController | null;
  state: RecordingSnapshot;
  colors: AppColors;
}) {
  if (!controller) return null;
  if (hasTransport(state))
    return (
      <Transport
        controller={controller}
        state={state}
        colors={colors}
        inMeeting={
          state.active?.kind === "meeting" && (state.active.noteId ?? state.active.id) === selectedId
        }
      />
    );
  const error = state.startError || state.error || state.recoveryError;
  const original = !state.startError && state.recoveryError ? state.retained?.[0] : undefined;
  const unassigned = !error && state.unassigned[0];
  if (!error && !unassigned && !state.recentNoteId) return null;
  return (
    <View
      testID="recording-result"
      style={[
        styles.result,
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
        testID={state.startError ? "recording-start-error" : undefined}
        accessibilityRole={error ? "alert" : undefined}
        style={{ flex: 1, minWidth: error ? "55%" : 0, color: colors.text, fontSize: 13 }}
      >
        {error || (unassigned ? "Запись с часов готова. Добавить в этот аккаунт?" : "Встреча сохранена")}
      </Text>
      <View style={styles.resultActions}>
        {original && (
          <IconButton
            name="arrow-down-to-line"
            label="Сохранить исходный аудиофайл"
            testID="export-recording"
            colors={colors}
            onPress={() => {
              void controller.exportRecording(original.id);
            }}
          />
        )}
        {!state.startError && (
          <Pressable
            testID={error ? "retry-recording" : unassigned ? "claim-watch-recording" : "open-recorded-meeting"}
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
        )}
        {!unassigned && (
          <IconButton
            colors={colors}
            name="x"
            label="Закрыть уведомление о записи"
            onPress={() => controller.dismissError()}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  microphone: { alignItems: "center", justifyContent: "center" },
  lockHint: {
    position: "absolute",
    width: 44,
    height: 72,
    bottom: 88,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  halo: { position: "absolute", width: 70, height: 70, top: -13, left: -13, borderRadius: 35 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  time: { flexDirection: "row", alignItems: "center", gap: 7 },
  meter: {
    flex: 1,
    minWidth: 24,
    height: 32,
    flexDirection: "row",
    alignItems: "center",
    gap: 1.5,
    justifyContent: "center",
    overflow: "hidden",
  },
  voiceHint: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingLeft: 13,
    paddingRight: 22,
  },
  direction: { flexDirection: "row", alignItems: "center", gap: 1 },
  clock: { alignItems: "flex-start", gap: 1, paddingLeft: 2, paddingRight: 4, maxWidth: 96 },
  modeButton: { flexShrink: 1, minWidth: 66, minHeight: 44, justifyContent: "center" },
  modeChip: {
    flexDirection: "row",
    minHeight: 34,
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 18,
    alignItems: "center",
    gap: 5,
  },
  mode: { fontSize: 13, fontWeight: "500", flexShrink: 1, textAlign: "center" },
  finish: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", minHeight: 44, minWidth: 44,
    borderRadius: 22, paddingHorizontal: 9, gap: 4,
  },
  transportWrap: {
    width: "100%",
    alignSelf: "center",
    maxWidth: 540,
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 4,
  },
  desktopTransport: { maxWidth: 620, paddingVertical: 6 },
  desktopBar: { borderRadius: 12, minHeight: 48, paddingVertical: 4, paddingHorizontal: 7 },
  bar: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 28,
    padding: 5,
    minHeight: 56,
    justifyContent: "center",
  },
  transportRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 3,
  },
  transportStack: { paddingLeft: 12, gap: 12 },
  result: {
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: 12,
    rowGap: 2,
    paddingHorizontal: 16,
    paddingVertical: 6,
    minHeight: 56,
  },
  resultActions: { flexDirection: "row", alignItems: "center", gap: 12, marginLeft: "auto", maxWidth: "100%" },
  action: { minHeight: 44, flexShrink: 1, paddingHorizontal: 5, justifyContent: "center" },
});
