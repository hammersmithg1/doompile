import { memo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type PressableProps,
} from "react-native";
import { PhotoPreview } from "./PhotoViews";
import { SwipeActions } from "./SwipeActions";
import { useHorizontalDrag, type DragPoint } from "./horizontal";
import { Icon, useDesktop, useHover } from "./Ui";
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
  revision,
  favorite,
  seek,
  caption,
  fragment,
  fragmentImage,
  delivery,
  detail,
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
  detail?: string;
  deviceIcon?: "monitor" | "smartphone";
  position?: number;
  seek: (id: string, milliseconds: number) => void;
  revision: string;
  act: (id: string, action: MessageAction, revision: string, point?: DragPoint) => void;
}) {
  const desktop = useDesktop();
  const { hovered, ...hover } = useHover();
  const voice = item.kind === "audio";
  const command = (action: MessageAction) => act(item.id, action, revision);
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
  const paper = !image && !voice;
  const [first, ...lines] = text?.trim().split(/\n+/) ?? [];
  const preview = lines.join(" ") || (detail && detail.trim() !== first && !fragment ? detail.trim() : "");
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
    <View ref={(view) => reveal(item.id, view)} collapsable={false} style={[
      styles.wrapper, (desktop || paper) && { marginVertical: 0, borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: colors.line, paddingVertical: photoOnly ? 8 : desktop ? 3 : 1 }, photoOnly && styles.photoOnly,
    ]}>
      <SwipeActions
        colors={colors}
        disabled={interactionDisabled}
        revision={revision}
        menuID={"capture-actions-" + item.id}
        menuLabel={"Действия с сообщением · " + (label.slice(0, 60) || time)}
        open={() => command(missing || (voice && recording) ? "menu" : "open")}
        menu={point => act(item.id, "menu", revision, point)}
        right={
          missing || scrubbable || empty
            ? undefined
            : item.noteId
              ? {
                  icon: favorite ? "pin-off" : "pin",
                  quick: true,
                  label: pin,
                  hint: pin,
                  run: () => command("pin"),
                }
              : item.kind === "text"
                ? {
                    icon: "circle-check",
                    label: "Сделать задачей",
                    hint: "В задачу",
                    quick: true,
                    run: () => command("task"),
                  }
                : {
                    icon: "file-text",
                    label: "Продолжить в заметке",
                    hint: "В заметку",
                    run: () => command("note"),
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
                run: () => command("delete"),
              }
        }
      >
        {(control, canTap) =>
          voice ? (
            <View
              style={[
                styles.row,
                styles.voiceRow,
                desktop && styles.desktopRow,
                {
                  backgroundColor: desktop ? "transparent" : colors.surface,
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
                key={item.audioId}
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
              {...(desktop ? hover : {})}
              testID={"daily-capture-" + item.id}
              disabled={interactionDisabled}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityHint={status + ". " + control.accessibilityHint}
              style={({ pressed }) => [
                styles.row,
                {
                  backgroundColor: pressed || hovered ? colors.tool : desktop || paper ? "transparent" : colors.surface,
                  opacity: missing ? 0.65 : 1,
                },
                desktop ? styles.desktopRow : paper && styles.mobileRow,
                !!fragment && styles.filedRow,
                !!image && styles.withPhoto,
                photoOnly && styles.barePhoto,
                photoOnly && pressed && { opacity: 0.8 },
              ]}
            >
              {((paper && !fragment) || (!!item.noteId && !fragment)) && (
                <View style={{ alignSelf: "flex-start", marginTop: 2 }}>
                  <Icon
                    name={item.kind === "meeting" ? "calendar" : url ? "link2" : item.noteId ? "file-text" : "file"}
                    color={item.noteId ? colors.accent : colors.muted}
                    size={17}
                  />
                </View>
              )}
              {!!image && (
                <PhotoPreview store={photos} id={image} active={active} colors={colors} confirmed={delivery === "confirmed"}
                  thumbnail={!photoOnly} />
              )}
              {!photoOnly && <View style={[styles.content, !!fragment && styles.filedContent]}>
                {!!first && (
                  <Text numberOfLines={preview || item.noteId || url ? 2 : 3}
                    style={[styles.text, desktop && { fontSize: 15, lineHeight: 21 }, {
                      color: empty ? colors.muted : url ? colors.link : colors.text,
                      fontWeight: desktop || item.noteId || preview ? "600" : "500",
                    }]}>
                    {first}
                  </Text>
                )}
                {!!preview && (
                  <Text numberOfLines={2} style={{ color: colors.muted, fontSize: 14, lineHeight: 20 }}>
                    {preview}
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
  const drag = useRef<{ x: number; moved: boolean; ms?: number }>({ x: 0, moved: false });
  const handlers = useHorizontalDrag({
    enabled: scrubbable,
    begin: x => { drag.current = { x, moved: false }; },
    canStart: () => track.current > 0,
    moved: () => { drag.current.moved = true; },
    move: dx => {
      const progress = (drag.current.x + dx) / track.current;
      drag.current.ms = Math.max(0, Math.min(1, progress)) * duration;
      setPreview(drag.current.ms);
    },
    finish: commit => {
      setPreview(undefined);
      if (commit && scrubbable && drag.current.ms !== undefined) jump(drag.current.ms);
    },
  });
  return (
    <>
      <View
        {...handlers}
        style={styles.track}
        onLayout={(e) => {
          track.current = e.nativeEvent.layout.width;
        }}
      >
        <Pressable
          testID={"voice-progress-" + id}
          accessible={scrubbable}
          {...(Platform.OS === "web" && !scrubbable ? { tabIndex: -1 as const, "aria-hidden": true } : {})}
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
          onLongPress={event => {
            if (!scrubbable || !drag.current.moved) open.onLongPress?.(event);
          }}
          delayLongPress={open.delayLongPress}
          onPress={(event) => {
            if (!scrubbable) return open.onPress?.(event);
            if (drag.current.moved || !canTap()) return;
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
    borderRadius: 12,
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
  desktopRow: { minHeight: 48, borderRadius: 7, paddingHorizontal: 6, paddingVertical: 11 },
  mobileRow: { minHeight: 50, paddingHorizontal: 1, paddingVertical: 11, gap: 9, borderRadius: 7 },
  content: { flex: 1, minWidth: 0, gap: 4 },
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
