import { memo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type PressableProps,
} from "react-native";
import { PhotoPreview } from "./PhotoViews";
import { SwipeActions } from "./SwipeActions";
import { Icon } from "./Ui";
import type { DailyCapture } from "./daily";
import { deliveryIcons, deliveryLabels, type Delivery } from "./delivery";
import type { Photos } from "./photos";
import type { AppColors } from "./theme";
import { audioTime } from "./recording-types";

const captureTime = new Intl.DateTimeFormat("ru", {
  hour: "2-digit",
  minute: "2-digit",
});
export type MessageAction = "open" | "menu" | "delete" | "task" | "note" | "pin";

// Only primitives and stable handles cross this boundary. A playback tick or
// a new message should never invalidate the rest of the feed.
export const InboxMessage = memo(function InboxMessage({
  reveal,
  colors,
  active,
  photos,
  interactionDisabled,
  missing,
  playing,
  recording,
  position,
  act,
  favorite,
  seek,
  caption,
  fragment,
  fragmentImage,
  delivery,
  deviceIcon,
  ...item
}: Omit<DailyCapture, "node"> & {
  reveal: (id: string, view: View | null) => void;
  colors: AppColors;
  active: boolean;
  photos: Photos;
  interactionDisabled: boolean;
  missing: boolean;
  playing: boolean;
  recording: boolean;
  favorite: boolean;
  caption?: string;
  fragment?: string;
  fragmentImage?: string;
  delivery: Delivery;
  deviceIcon?: "monitor" | "smartphone";
  position?: number;
  seek: (id: string, milliseconds: number) => void;
  act: (id: string, action: MessageAction) => void;
}) {
  const voice = item.kind === "audio";
  const duration = item.durationMs ?? 0;
  const scrubbable =
    !!item.audioId && !interactionDisabled && !recording && position !== undefined && duration > 0;
  const jump = (ms: number) => {
    if (scrubbable) seek(item.audioId!, Math.min(duration, Math.max(0, ms)));
  };
  const image = item.photoId || fragmentImage;
  const empty = item.kind === "text" && !item.text.trim();
  const repair = "Пустое сообщение · Редактировать";
  const text = empty ? repair : image ? caption : fragment ?? item.text;
  const photoOnly = !!item.photoId && !text;
  const label = fragment
    ? `${fragment}${/[.!?…]$/.test(fragment) ? "" : "."} В заметке «${item.text}»`
    : empty ? repair : item.text;
  const url = item.kind === "text" && /^https?:\/\/[^\s]+$/i.test(item.text);
  const pin = favorite ? "Открепить" : "Закрепить";
  const time = item.capturedAt ? captureTime.format(new Date(item.capturedAt)) : "";
  const status = deliveryLabels[delivery];
  const stamp = (
    <View pointerEvents="none" style={[styles.stamp, photoOnly && styles.photoTime]}>
      {!!time && <Text style={[styles.time, { color: photoOnly ? "#fff" : colors.muted }]}>{time}</Text>}
      <View
        testID={"capture-status-" + item.id}
        accessible
        accessibilityLabel={status}
        accessibilityRole="image"
      >
        <Icon name={delivery === "local" && deviceIcon ? deviceIcon : deliveryIcons[delivery]} size={15}
          color={photoOnly ? "#fff" : delivery === "failed" ? colors.danger : colors.muted} />
      </View>
    </View>
  );
  return (
    <View ref={(view) => reveal(item.id, view)} collapsable={false} style={[styles.wrapper, photoOnly && styles.photoOnly]}>
      <SwipeActions
        colors={colors}
        disabled={interactionDisabled}
        hoverActions={!voice && !photoOnly}
        menuID={"capture-actions-" + item.id}
        menuLabel="Действия с сообщением"
        open={() => act(item.id, missing || (voice && recording) ? "menu" : "open")}
        menu={() => act(item.id, "menu")}
        right={
          missing || scrubbable || empty
            ? undefined
            : item.noteId
              ? {
                  icon: "pin",
                  label: pin,
                  hint: pin,
                  run: () => act(item.id, "pin"),
                }
              : item.kind === "text"
                ? {
                    icon: "circle-check",
                    label: "Сделать задачей",
                    hint: "В задачи",
                    run: () => act(item.id, "task"),
                  }
                : {
                    icon: "file-text",
                    label: "Продолжить в заметке",
                    hint: "В заметку",
                    run: () => act(item.id, "note"),
                  }
        }
        left={
          scrubbable
            ? undefined
            : {
                icon: "trash2",
                label: "Удалить",
                hint: "Удалить",
                danger: true,
                run: () => act(item.id, "delete"),
              }
        }
      >
        {(control, canTap) =>
          voice ? (
            <View
              style={[
                styles.row,
                styles.voiceRow,
                {
                  backgroundColor: colors.surface,
                  opacity: recording ? 0.65 : 1,
                },
              ]}
            >
              <Pressable
                {...control}
                testID={"daily-capture-" + item.id}
                disabled={interactionDisabled}
                accessibilityRole="button"
                accessibilityLabel={`${playing ? "Приостановить" : "Воспроизвести"} голосовое сообщение, ${audioTime(duration)}`}
                accessibilityHint={status + ". " + control.accessibilityHint}
                style={({ pressed }) => [styles.playTarget, { opacity: pressed ? 0.6 : 1 }]}
              >
                <View style={[styles.play, { backgroundColor: colors.limeSoft }]}>
                  <Icon name={playing ? "pause" : "play"} color={colors.text} size={18} />
                </View>
              </Pressable>
              <VoiceTrack
                id={item.id}
                colors={colors}
                duration={duration}
                position={scrubbable ? position : undefined}
                waveform={item.waveform}
                disabled={interactionDisabled}
                open={control}
                canTap={canTap}
                jump={jump}
              />
              {stamp}
            </View>
          ) : (
            <Pressable
              {...control}
              testID={"daily-capture-" + item.id}
              disabled={interactionDisabled}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityHint={status + ". " + control.accessibilityHint}
              style={({ pressed }) => [
                styles.row,
                {
                  backgroundColor: pressed ? colors.tool : colors.surface,
                  opacity: missing ? 0.65 : 1,
                },
                !!fragment && styles.filedRow,
                !!image && styles.withPhoto,
                photoOnly && styles.barePhoto,
                photoOnly && pressed && { opacity: 0.8 },
              ]}
            >
              {!!item.noteId && !fragment && (
                <Icon
                  name={item.kind === "meeting" ? "calendar" : "file-text"}
                  color={colors.accent}
                  size={19}
                />
              )}
              {!!image && (
                <PhotoPreview store={photos} id={image} active={active} colors={colors} confirmed={delivery === "confirmed"}
                  thumbnail={!photoOnly} />
              )}
              {!photoOnly && <View style={[styles.content, !!fragment && styles.filedContent]}>
                {!!text && (
                  <Text
                    numberOfLines={item.noteId || url ? 2 : 4}
                    style={[
                      styles.text,
                      {
                        color: empty ? colors.muted : url ? colors.link : colors.text,
                        fontWeight: item.noteId && !fragment ? "600" : "400",
                      },
                    ]}
                  >
                    {text}
                  </Text>
                )}
                {!!fragment && (
                  <View style={styles.destination}>
                    <Icon name="file-text" color={colors.muted} size={13} />
                    <Text numberOfLines={1} style={[styles.destinationText, { color: colors.muted }]}>
                      {item.text}
                    </Text>
                  </View>
                )}
                {(missing || (item.kind === "meeting" && duration > 0)) && (
                  <Text style={{ color: colors.muted, fontSize: 13 }}>
                    {missing ? "Заметка недоступна" : audioTime(duration)}
                  </Text>
                )}
              </View>}
              {favorite && <Icon name="pin" color={colors.accent} size={14} />}
              {stamp}
            </Pressable>
          )
        }
      </SwipeActions>
    </View>
  );
});

// The waveform owns horizontal motion while the player is active. Holding
// without moving still opens the usual message actions, and vertical motion
// stays with the feed. A drag previews locally and seeks once on release.
function VoiceTrack({
  id,
  duration,
  position,
  waveform,
  colors,
  disabled,
  open,
  canTap,
  jump,
}: {
  id: string;
  duration: number;
  position?: number;
  waveform?: string;
  colors: AppColors;
  disabled: boolean;
  open: Pick<PressableProps, "onLongPress" | "onPress" | "delayLongPress">;
  canTap: () => boolean;
  jump: (ms: number) => void;
}) {
  const track = useRef(0);
  const scrubbable = position !== undefined && !disabled;
  const [preview, setPreview] = useState<number>();
  const elapsed = scrubbable ? (preview ?? position) : 0;
  const progress = Math.max(0, Math.min(1, elapsed / Math.max(1, duration)));
  const drag = useRef<{
    x: number;
    y: number;
    left: number;
    dragging: boolean;
  } | null>(null);
  const at = (e: GestureResponderEvent) => {
    const start = drag.current;
    if (!start || !track.current || !scrubbable) return;
    return Math.max(0, Math.min(1, (e.nativeEvent.pageX - start.left) / track.current)) * duration;
  };
  const cancel = () => {
    drag.current = null;
    setPreview(undefined);
  };
  return (
    <>
      <View
        style={styles.track}
        onLayout={(e) => {
          track.current = e.nativeEvent.layout.width;
        }}
        onStartShouldSetResponderCapture={(event) => {
          if (!scrubbable || !canTap()) return false;
          const { pageX: x, pageY: y, locationX } = event.nativeEvent;
          const left =
            Platform.OS === "web"
              ? (event.currentTarget as unknown as HTMLElement).getBoundingClientRect().left + window.scrollX
              : x - locationX;
          drag.current = { x, y, left, dragging: false };
          return false;
        }}
        onMoveShouldSetResponderCapture={({ nativeEvent: e }) => {
          const start = drag.current;
          if (!start || !scrubbable || !canTap()) return false;
          const dx = Math.abs(e.pageX - start.x),
            dy = Math.abs(e.pageY - start.y);
          if (dy > 8 && dy >= dx) drag.current = null;
          return dx > 6 && dx > dy * 1.35;
        }}
        onResponderGrant={(event) => {
          if (drag.current) drag.current.dragging = true;
          setPreview(at(event));
        }}
        onResponderMove={(event) => setPreview(at(event))}
        onResponderRelease={(event) => {
          const ms = at(event);
          cancel();
          if (ms !== undefined && canTap()) jump(ms);
        }}
        onResponderTerminate={cancel}
      >
        <Pressable
          testID={"voice-progress-" + id}
          accessible={scrubbable}
          accessibilityLabel="Позиция в голосовом сообщении"
          disabled={disabled}
          accessibilityRole={scrubbable ? "adjustable" : undefined}
          accessibilityValue={
            scrubbable
              ? {
                  min: 0,
                  max: Math.round(duration),
                  now: Math.min(duration, Math.round(position!)),
                  text: audioTime(position!) + " из " + audioTime(duration),
                }
              : undefined
          }
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={({ nativeEvent }) =>
            jump((position ?? 0) + (nativeEvent.actionName === "increment" ? 5000 : -5000))
          }
          {...(Platform.OS === "web" && scrubbable
            ? {
                role: "slider" as const,
                "aria-valuemin": 0,
                "aria-valuemax": Math.round(duration),
                "aria-valuenow": Math.min(Math.round(duration), Math.round(position!)),
                "aria-valuetext": audioTime(position!) + " из " + audioTime(duration),
                tabIndex: 0 as const,
                onKeyDown: (event: React.KeyboardEvent) => {
                  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                  event.preventDefault();
                  jump(
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? duration
                        : position! + (event.key === "ArrowLeft" ? -5000 : 5000),
                  );
                },
              }
            : {})}
          onLongPress={open.onLongPress}
          delayLongPress={open.delayLongPress}
          onPress={(event) => {
            if (!canTap() || drag.current?.dragging) return;
            if (!scrubbable) return open.onPress?.(event);
            if (Platform.OS === "web") {
              const rect = (event.currentTarget as unknown as HTMLElement).getBoundingClientRect();
              const x = (event.nativeEvent as unknown as MouseEvent).clientX - rect.left;
              if (rect.width > 0 && Number.isFinite(x)) jump((x / rect.width) * duration);
            } else if (track.current > 0) jump((event.nativeEvent.locationX / track.current) * duration);
          }}
          style={styles.touchTrack}
        >
          <View pointerEvents="none" style={[styles.waveContainer, { marginHorizontal: 5 }]}>
            {waveform ? (
              <View style={styles.wave}>
                {Array.from(waveform, (value, i) => (
                  <View
                    key={i}
                    style={{
                      flex: 1,
                      height: 3 + parseInt(value, 16) * 1.5,
                      borderRadius: 2,
                      opacity: i / 36 < progress ? 1 : 0.55,
                      backgroundColor: i / 36 < progress ? colors.accent : colors.muted,
                    }}
                  />
                ))}
              </View>
            ) : (
              <View style={[styles.rail, { backgroundColor: colors.line }]}>
                <View
                  style={[
                    styles.filled,
                    {
                      backgroundColor: colors.accent,
                      width: `${progress * 100}%`,
                    },
                  ]}
                />
              </View>
            )}
            {scrubbable && (
              <View
                style={[
                  styles.thumb,
                  {
                    left: `${progress * 100}%`,
                    backgroundColor: colors.accent,
                  },
                ]}
              />
            )}
          </View>
        </Pressable>
      </View>
      <Text testID={"voice-elapsed-" + id} numberOfLines={1} style={[styles.timer, { color: colors.text }]}>
        {scrubbable && elapsed < duration ? audioTime(elapsed) : audioTime(duration)}
      </Text>
    </>
  );
}

const styles = StyleSheet.create({
  touchTrack: { flex: 1, justifyContent: "center" },
  thumb: {
    position: "absolute",
    width: 9,
    height: 9,
    borderRadius: 5,
    marginLeft: -4.5,
  },
  wrapper: { marginVertical: 3 },
  photoOnly: { alignSelf: "flex-start", maxWidth: "100%" },
  filedRow: { paddingVertical: 8 },
  filedContent: { gap: 2 },
  destination: { flexDirection: "row", alignItems: "center", gap: 4 },
  destinationText: { flexShrink: 1, fontSize: 13, lineHeight: 16 },
  withPhoto: { paddingLeft: 6, paddingVertical: 6 },
  barePhoto: { paddingVertical: 0, paddingHorizontal: 0, paddingLeft: 0, overflow: "hidden" },
  photoTime: {
    position: "absolute", bottom: 6, right: 6,
    paddingHorizontal: 7, borderRadius: 10, overflow: "hidden",
    backgroundColor: "rgba(0,0,0,0.6)",
  },
  row: {
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 16,
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
  content: { flex: 1, minWidth: 0, gap: 5 },
  text: { fontSize: 16, lineHeight: 22, letterSpacing: -0.12 },
  stamp: {
    alignSelf: "flex-end",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 20,
  },
  time: {
    lineHeight: 20,
    fontSize: 12,
    fontVariant: ["tabular-nums"],
  },
  voiceRow: { paddingVertical: 5, paddingLeft: 7, gap: 8 },
  playTarget: {
    width: 44,
    height: 44,
    justifyContent: "center",
    alignItems: "center",
  },
  track: {
    height: 44,
    flex: 1,
    maxWidth: 202,
    minWidth: 0,
    justifyContent: "center",
    overflow: "hidden",
  },
  waveContainer: { flexDirection: "row", alignItems: "center" },
  play: {
    width: 34,
    height: 34,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 17,
  },
  wave: { flexDirection: "row", flex: 1, alignItems: "center", gap: 1 },
  rail: { height: 4, flex: 1, minWidth: 12, maxWidth: 230, borderRadius: 2 },
  filled: { height: 4, borderRadius: 2 },
  timer: {
    fontSize: 13,
    lineHeight: 20,
    marginRight: "auto",
    fontVariant: ["tabular-nums"],
  },
});
