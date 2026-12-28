import { useEffect, useRef, useState, type ReactNode } from "react";
import { Image, Platform, Text, View } from "react-native";
import { Action, DialogActions, Sheet } from "./Controls";
import { BackLayer } from "./BackLayer";
import { draftDocument, updateDraft, type DailySessionStore } from "./drafts";
import { newNote } from "./model";
import type { EditorMediaAction } from "./recording-types";
import type { RecordingController } from "./recordings";
import type { AppColors } from "./theme";
import { Pressable, IconButton } from "./Ui";
import type { EditorProps } from "./Workspace";

/** The same editor, backed only by this account's per-day draft store.
 * No repository write (including a photo upload) until explicit confirmation. */
export function ExpandedDraft({
  date, store, colors, dark, desktop, active, sending, error, render, recordings, collapse, discard, create,
}: {
  date: string;
  store: DailySessionStore;
  colors: AppColors;
  dark: boolean;
  desktop: boolean;
  active: boolean;
  sending: boolean;
  error: string;
  render: (editor: EditorProps) => ReactNode;
  recordings: RecordingController | null;
  collapse: () => void;
  discard: () => void;
  create: (record?: EditorMediaAction) => void;
}) {
  const { drafts, documents, photoDrafts } = store.getSnapshot();
  const [note] = useState(() => ({
    ...newNote(), content: draftDocument(drafts[date] ?? "", documents?.[date]),
  }));
  const current = useRef(note.content);
  const [confirm, setConfirm] = useState<"discard" | EditorMediaAction | null>(null);
  const photo = photoDrafts[date];
  const empty = !drafts[date]?.trim() && !photo && !documents?.[date];
  const close = useRef(collapse);
  close.current = collapse;
  const canCollapse = active && !sending && !confirm;
  const detail = confirm === "discard" ? "В инбоксе и заметках ничего не появится"
    : "В инбоксе останется ссылка на заметку со встречей";
  const available = useRef(canCollapse);
  available.current = canCollapse;
  useEffect(() => {
    if (Platform.OS !== "web") return;
    // Let browser Back return to the same day. The history entry carries
    // no draft, note or account data and is removed on explicit collapse.
    const key = crypto.randomUUID();
    const frame = requestAnimationFrame(() => {
      history.pushState({ ...history.state, doompileDraft: key }, "");
    });
    const back = () => {
      if (available.current) close.current();
      else {
        setConfirm(null);
        history.pushState({ ...history.state, doompileDraft: key }, "");
      }
    };
    window.addEventListener("popstate", back);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("popstate", back);
      if (history.state?.doompileDraft === key) history.back();
    };
  }, []);
  useEffect(() => {
    if (!active || sending || confirm || Platform.OS !== "web") return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat || event.isComposing ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      close.current();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [active, sending, confirm]);
  const draft = (
    <View testID="expanded-draft" onAccessibilityEscape={canCollapse ? collapse : undefined}
      style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingVertical: 4 }}>
        <IconButton testID="collapse-draft" name="minimize2" label="Свернуть черновик" compact={desktop} colors={colors}
          onPress={collapse} disabled={sending} />
        <Text accessibilityRole="header" numberOfLines={1}
          style={{ color: colors.muted, fontSize: 15, flex: 1, marginLeft: 4 }}>Черновик</Text>
        {!!photo && <Image accessibilityLabel="Выбранное фото" testID="expanded-draft-photo"
          source={{ uri: photo }} style={{ width: 36, height: 36, borderRadius: 9 }} />}
        <IconButton testID="discard-draft" name="trash2" label="Убрать черновик" compact={desktop} colors={colors}
          disabled={sending} onPress={() => empty ? discard() : setConfirm("discard")} />
        <Pressable testID="create-draft-note" accessibilityRole="button" disabled={empty || sending}
          onPress={() => create()} style={({ pressed }) => ({
            borderRadius: desktop ? 8 : 22, minHeight: desktop ? 34 : 44, paddingHorizontal: 14, maxWidth: "48%",
            justifyContent: "center", backgroundColor: colors.lime,
            opacity: empty || sending || pressed ? 0.55 : 1,
          })}>
          <Text style={{ color: colors.onLime, fontWeight: "600", fontSize: 15 }}>
            {sending ? "Сохраняем…" : "Создать заметку"}
          </Text>
        </Pressable>
      </View>
      {!!error && <Text accessibilityRole="alert" style={{ color: colors.danger, padding: 8 }}>{error}</Text>}
      {/* The native opening preview fills its nearest pane. Bound both the
          preview and WebView below the header, even while following the tail. */}
      <View style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
        {render({
          note: { ...note, content: current.current }, dark, desktop, active: active && !sending && !confirm,
          autoFocus: true,
          onCollapseDraft: collapse,
          getCurrentDocument: () => ({ content: current.current, resetKey: 0 }),
          onChange: (content) => {
            current.current = content;
            store.update((session) => updateDraft(session, date, content));
          },
          ...(recordings ? {
            mediaState: recordings.editorState(note),
            onMediaAction: (action: EditorMediaAction) => {
              if (action.type === "meeting-record" && action.action === "start") setConfirm(action);
            },
          } : {}),
        })}
      </View>
      {confirm && (
        <Sheet colors={colors} title={confirm === "discard" ? "Убрать черновик?" : "Создать заметку для записи?"}
          close={() => setConfirm(null)}>
          {desktop && <Text style={{ color: colors.muted, fontSize: 15 }}>{detail}</Text>}
          <DialogActions colors={colors} cancel={() => setConfirm(null)}>
            {confirm === "discard" ? (
              <Action colors={colors} label="Убрать черновик" testID="confirm-discard-draft" danger
                detail={desktop ? undefined : detail} icon="trash2" onPress={discard} />
            ) : (
              <Action colors={colors} label="Создать и начать запись" icon="mic" primary={desktop}
                detail={desktop ? undefined : detail} onPress={() => { setConfirm(null); create(confirm); }} />
            )}
          </DialogActions>
        </Sheet>
      )}
    </View>
  );
  return <BackLayer background={colors.background} onBack={collapse} disabled={!canCollapse}>{draft}</BackLayer>;
}
