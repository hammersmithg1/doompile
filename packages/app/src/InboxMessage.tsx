import { memo, useRef } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { PhotoPreview } from "./PhotoViews";
import { SwipeActions } from "./SwipeActions";
import { Icon } from "./Ui";
import type { DailyCapture } from "./daily";
import type { Photos } from "./photos";
import type { AppColors } from "./theme";
import { audioTime } from "./recording-types";

const captureTime = new Intl.DateTimeFormat("ru", { hour: "2-digit", minute: "2-digit" });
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
  position?: number;
  seek: (id: string, milliseconds: number) => void;
  act: (id: string, action: MessageAction) => void;
}) {
  const voice = item.kind === "audio";
  const duration = item.durationMs ?? 0;
  const progress = Math.min(1, Math.max(0, (position ?? 0) / Math.max(1, duration)));
  const track = useRef(0);
  const scrubbable =
    !!item.audioId && !interactionDisabled && !recording && position !== undefined && duration > 0;
  const jump = (ms: number) => {
    if (scrubbable) seek(item.audioId!, Math.min(duration, Math.max(0, ms)));
  };
  const text = item.photoId ? caption : item.text;
  const url = item.kind === "text" && /^https?:\/\/[^\s]+$/i.test(item.text);
  const pin = favorite ? "Открепить" : "Закрепить";
  const time = item.capturedAt ? captureTime.format(new Date(item.capturedAt)) : "";
  return (
    <View ref={(view) => reveal(item.id, view)} collapsable={false} style={styles.wrapper}>
      <SwipeActions
        colors={colors}
        disabled={interactionDisabled}
        hoverActions={!voice}
        menuID={"capture-actions-" + item.id}
        menuLabel="Действия с сообщением"
        open={() => act(item.id, missing || (voice && recording) ? "menu" : "open")}
        menu={() => act(item.id, "menu")}
        right={
          missing
            ? undefined
            : item.noteId
              ? { icon: "pin", label: pin, hint: pin, run: () => act(item.id, "pin") }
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
        left={{
          icon: "trash2",
          label: "Удалить",
          hint: "Удалить",
          danger: true,
          run: () => act(item.id, "delete"),
        }}
      >
        {(control, canTap) =>
          voice ? (
            <View
              style={[
                styles.row,
                styles.voiceRow,
                { backgroundColor: colors.surface, opacity: recording ? 0.65 : 1 },
              ]}
            >
              <Pressable
                {...control}
                testID={"daily-capture-" + item.id}
                disabled={interactionDisabled}
                accessibilityRole="button"
                accessibilityLabel={`${playing ? "Приостановить" : "Воспроизвести"} голосовое сообщение, ${audioTime(duration)}`}
                style={({ pressed }) => [styles.playTarget, { opacity: pressed ? 0.6 : 1 }]}
              >
                <View style={[styles.play, { backgroundColor: colors.limeSoft }]}>
                  <Icon name={playing ? "pause" : "play"} color={colors.text} size={18} />
                </View>
              </Pressable>
              <Pressable
                testID={"voice-progress-" + item.id}
                accessible={scrubbable}
                accessibilityLabel="Позиция в голосовом сообщении"
                disabled={interactionDisabled}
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
                onLongPress={control.onLongPress}
                delayLongPress={control.delayLongPress}
                onLayout={(e) => {
                  track.current = e.nativeEvent.layout.width;
                }}
                onPress={(event) => {
                  if (!canTap()) return;
                  if (!scrubbable) return control.onPress?.(event);
                  if (Platform.OS === "web") {
                    const rect = (event.currentTarget as unknown as HTMLElement).getBoundingClientRect();
                    const x = (event.nativeEvent as unknown as MouseEvent).clientX - rect.left;
                    if (rect.width > 0 && Number.isFinite(x)) jump((x / rect.width) * duration);
                  } else if (track.current > 0)
                    jump((event.nativeEvent.locationX / track.current) * duration);
                }}
                style={styles.track}
              >
                <View pointerEvents="none" style={styles.waveContainer}>
                  {item.waveform ? (
                    <View style={styles.wave}>
                      {Array.from(item.waveform, (value, i) => (
                        <View
                          key={i}
                          style={{
                            flex: 1,
                            maxWidth: 4,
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
                          { backgroundColor: colors.accent, width: `${progress * 100}%` },
                        ]}
                      />
                    </View>
                  )}
                </View>
              </Pressable>
              <Text numberOfLines={1} style={[styles.timer, { color: colors.text }]}>
                {scrubbable && position! < duration ? audioTime(position!) : audioTime(duration)}
              </Text>
              {!!time && <Text style={[styles.time, { color: colors.muted }]}>{time}</Text>}
            </View>
          ) : (
            <Pressable
              {...control}
              testID={"daily-capture-" + item.id}
              disabled={interactionDisabled}
              accessibilityRole="button"
              accessibilityLabel={item.text}
              style={({ pressed }) => [
                styles.row,
                {
                  backgroundColor: pressed ? colors.tool : colors.surface,
                  opacity: missing ? 0.65 : 1,
                },
              ]}
            >
              {!!item.noteId && (
                <Icon
                  name={item.kind === "meeting" ? "calendar" : "file-text"}
                  color={colors.accent}
                  size={19}
                />
              )}
              <View style={styles.content}>
                {item.photoId && (
                  <PhotoPreview store={photos} id={item.photoId} active={active} colors={colors} />
                )}
                {!!text && (
                  <Text
                    numberOfLines={item.noteId || url ? 2 : 4}
                    style={[
                      styles.text,
                      {
                        color: url ? colors.link : colors.text,
                        fontWeight: item.noteId ? "600" : "400",
                      },
                    ]}
                  >
                    {text}
                  </Text>
                )}
                {(missing || (item.kind === "meeting" && duration > 0)) && (
                  <Text style={{ color: colors.muted, fontSize: 13 }}>
                    {missing ? "Заметка недоступна" : audioTime(duration)}
                  </Text>
                )}
              </View>
              {favorite && <Icon name="pin" color={colors.accent} size={14} />}
              {!!time && <Text style={[styles.time, { color: colors.muted }]}>{time}</Text>}
            </Pressable>
          )
        }
      </SwipeActions>
    </View>
  );
});

const styles = StyleSheet.create({
  wrapper: { marginVertical: 3 },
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
  time: { alignSelf: "flex-end", lineHeight: 20, fontSize: 12, fontVariant: ["tabular-nums"] },
  voiceRow: { paddingVertical: 5, paddingLeft: 7, gap: 8 },
  playTarget: { width: 44, height: 44, justifyContent: "center", alignItems: "center" },
  track: { height: 44, flex: 1, maxWidth: 202, minWidth: 0, justifyContent: "center", overflow: "hidden" },
  waveContainer: { flexDirection: "row", alignItems: "center" },
  play: { width: 34, height: 34, justifyContent: "center", alignItems: "center", borderRadius: 17 },
  wave: { flexDirection: "row", flex: 1, alignItems: "center", gap: 1 },
  rail: { height: 4, flex: 1, minWidth: 12, maxWidth: 230, borderRadius: 2 },
  filled: { height: 4, borderRadius: 2 },
  timer: { fontSize: 13, lineHeight: 20, marginRight: "auto", fontVariant: ["tabular-nums"] },
});
