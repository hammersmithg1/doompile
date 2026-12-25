import { useEffect, useRef, useState, type ReactNode } from "react";
import { Keyboard, Linking, Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { activity, activityTextLimit, type ActivityEntry } from "./activity";
import { DraftInput } from "./Controls";
import { pastedMacPhoto } from "./PhotoViews";
import { chooseFiles, downloadFile, keepFiles } from "./files";
import { browserFiles } from "../../editor/src/browser-files";
import { linkRanges } from "../../editor/src/external-links";
import { attachmentSize, maxBatch, maxFileBytes, type Attachment, type LocalAttachment } from "../../editor/src/attachments";
import { Pressable, commandKey, haptic, Icon, IconButton, useDesktop, useListAction, webA11y } from "./Ui";
import { taskStates } from "./task-pages";
import type { AppColors } from "./theme";
import type { Note } from "./model";
import type { Photos } from "./photos";
import type { NotesRepository } from "./repository";

export type CommentDraft = { text: string; result: boolean; files: LocalAttachment[] };
type Props = {
  note: Note;
  colors: AppColors;
  repository: NotesRepository;
  photos: Photos;
  drafts: Map<string, CommentDraft>;
  active: boolean;
};

export function TaskDocument({ children, available, timeline, showTimeline, ...props }: Props & {
  children: ReactNode;
  available: boolean;
  timeline: boolean;
  showTimeline: (open: boolean) => void;
}) {
  const desktop = useDesktop();
  const { colors, note } = props;
  const count = activity(note.content).length;
  return (
    <>
      {(available || timeline) && (
        <View style={[s.tabs, { borderColor: colors.line }, desktop && { paddingHorizontal: 36 }]} accessibilityRole="tablist">
          {[false, true].map(open => {
            const selected = open === timeline;
            const label = open ? "Активность" : "Заметка";
            return (
              <Pressable key={label} testID={open ? "task-activity-tab" : "task-body-tab"}
                accessibilityRole="tab" accessibilityState={{ selected }} {...webA11y({ selected })}
                accessibilityLabel={open && count ? label + ", " + count : label}
                style={({ pressed }) => [s.tab, {
                  minHeight: desktop ? 36 : 44, opacity: pressed ? .6 : 1,
                  borderColor: selected ? colors.accent : "transparent",
                }]}
                onPress={() => {
                  if (!selected) {
                    Keyboard.dismiss();
                    showTimeline(open);
                  }
                }}
              >
                <Text style={{ color: selected ? colors.text : colors.muted, fontSize: 14, fontWeight: "500" }}>{label}</Text>
                {open && count > 0 && <Text style={[s.count, { color: colors.muted, backgroundColor: colors.tool }]}>{count}</Text>}
              </Pressable>
            );
          })}
        </View>
      )}
      <View style={[s.flex, timeline && s.hidden]} pointerEvents={timeline ? "none" : "auto"}
        {...webA11y({ hidden: timeline })} accessibilityElementsHidden={timeline}
        {...(Platform.OS === "web" && { inert: timeline })}>
        {children}
      </View>
      {timeline && <Timeline key={note.id} {...props} />}
    </>
  );
}

function stamp(at: string) {
  const date = new Date(at);
  return date.toLocaleString("ru-RU", {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
    ...(date.getFullYear() !== new Date().getFullYear() && { year: "numeric" }),
  });
}

function EventRow({ entry, colors, save, error }: {
  entry: ActivityEntry;
  colors: AppColors;
  save: (file: Attachment) => void;
  error: (message: string) => void;
}) {
  const result = entry.kind === "result";
  const system = entry.kind === "status";
  const agent = entry.author === "agent";
  const actor = agent ? entry.name || "Агент" : "Я";
  const parts: ReactNode[] = [];
  if (!system) {
    let at = 0;
    for (const link of linkRanges(entry.text)) {
      parts.push(entry.text.slice(at, link.from), (
        <Text key={link.from} style={{ color: colors.link }} accessibilityRole="link"
          onPress={() => void Linking.openURL(link.href).catch(() => error("Не удалось открыть ссылку."))}>{link.href}</Text>
      ));
      at = link.to;
    }
    parts.push(entry.text.slice(at));
  }
  return (
    <View testID={"event-" + entry.kind} style={s.event}>
      <View style={[s.line, { backgroundColor: colors.line }]} />
      <View style={[s.avatar, { backgroundColor: agent || result ? colors.limeSoft : colors.tool }]}>
        <Icon name={system ? "refresh-cw" : agent ? "code2" : result ? "circle-check" : "user"}
          size={15} color={agent || result ? colors.accent : colors.muted} />
      </View>
      <View style={s.eventBody}>
        <View style={s.meta}>
          <Text style={{ color: system ? colors.muted : colors.text, fontSize: 14, fontWeight: "600", flexShrink: 1 }}>{actor}</Text>
          {result && <Text style={{ color: colors.accent, fontSize: 13, fontWeight: "600" }}>Результат</Text>}
          {system && (
            <Text style={{ color: colors.muted, fontSize: 14 }}>{taskStates[entry.from]} → {taskStates[entry.to]}</Text>
          )}
          <Text style={{ color: colors.muted, fontSize: 12 }}>{stamp(entry.at)}</Text>
        </View>
        {!system && !!entry.text && <Text style={[s.comment, { color: colors.text }]} selectable>{parts}</Text>}
        {!system && entry.files?.map(file => (
          <Pressable key={file.fileId} accessibilityRole="button" accessibilityLabel={"Скачать " + file.name}
            style={({ pressed }) => [s.file, { backgroundColor: colors.tool, opacity: pressed ? .6 : 1 }]}
            onPress={() => save(file)}>
            <Icon name={file.photo ? "image" : "file-text"} size={18} color={colors.accent} />
            <Text numberOfLines={1} ellipsizeMode="middle" style={{ flexShrink: 1, color: colors.text, fontSize: 14 }}>{file.name}</Text>
            <Text style={{ color: colors.muted, fontSize: 12 }}>{attachmentSize(file.size)}</Text>
            <Icon name="download" size={16} color={colors.muted} />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const empty: CommentDraft = { text: "", result: false, files: [] };
function Timeline({ note, colors, repository, photos, drafts, active }: Props) {
  const desktop = useDesktop();
  const list = useRef<ScrollView>(null);
  const surface = useRef<View>(null);
  const input = useRef<TextInput>(null);
  const [limit, setLimit] = useState(50);
  const [draft, setDraft] = useState(drafts.get(note.id) ?? empty);
  const [height, setHeight] = useState(40);
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const follow = useRef(true);
  const entries = activity(note.content);
  const patch = (change: Partial<CommentDraft>) => {
    const next = { ...(drafts.get(note.id) ?? empty), ...change };
    if (next.files.length || next.text || next.result) drafts.set(note.id, next);
    else drafts.delete(note.id);
    setDraft(next);
  };
  const enabled = active && !busy && !!(draft.text.trim() || draft.files.length);
  const attach = useListAction(async (files?: File[] | string) => {
    if (!active || working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      const additions = typeof files === "string"
        ? [{ data: await pastedMacPhoto(files), name: "Изображение.jpg" }]
        : files ? await browserFiles(files) : await chooseFiles();
      if (!additions.length) return;
      const all = [...draft.files, ...additions];
      if (all.length > maxBatch || all.reduce((n, file) => n + file.data.length, 0) > maxFileBytes * 4 / 3 + maxBatch * 64)
        throw new Error();
      patch({ files: all });
    } catch {
      setError("Выбери до 8 файлов общим размером до 16 МБ.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  });
  const send = async () => {
    if (!enabled || working.current) return;
    setBusy(true);
    working.current = true;
    setError("");
    try {
      const files = draft.files.length ? await keepFiles(photos, draft.files) : [];
      if (!repository.addActivity(note.id, draft.text, files, draft.result ? "result" : "comment")) {
        setError("Запись не поместилась в задачу. Текст и файлы остались в черновике.");
        return;
      }
      follow.current = true;
      if (Platform.OS !== "web") input.current?.clear();
      patch(empty);
      setHeight(40);
      haptic();
      if (desktop) requestAnimationFrame(() => input.current?.focus());
      else Keyboard.dismiss();
    } catch {
      setError("Не удалось сохранить вложение. Проверь свободное место.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  const save = async (file: Attachment) => {
    setError("");
    try { await downloadFile(photos, file); }
    catch { setError("Не удалось скачать файл. Проверь подключение."); }
  };
  useEffect(() => {
    if (!active || Platform.OS !== "web") return;
    const node = surface.current as unknown as HTMLElement;
    const files = (event: ClipboardEvent | DragEvent) => {
      const transfer = "clipboardData" in event ? event.clipboardData : event.dataTransfer;
      if (!transfer?.types.includes("Files")) return;
      event.preventDefault();
      if (event.type === "dragover") {
        transfer.dropEffect = "copy";
        setDrag(true);
      } else {
        setDrag(false);
        void attach(Array.from(transfer.files));
      }
    };
    const leave = (event: DragEvent) => {
      if (!node.contains(event.relatedTarget as Node | null)) setDrag(false);
    };
    node.addEventListener("paste", files, true);
    node.addEventListener("dragover", files);
    node.addEventListener("drop", files);
    node.addEventListener("dragleave", leave);
    return () => {
      node.removeEventListener("paste", files, true);
      node.removeEventListener("dragover", files);
      node.removeEventListener("drop", files);
      node.removeEventListener("dragleave", leave);
    };
  }, [active, attach]);
  return (
    <View testID="task-activity" style={s.flex} ref={surface}>
      <ScrollView style={s.flex} ref={list} keyboardShouldPersistTaps="handled" scrollEventThrottle={80}
        contentContainerStyle={[s.column, { paddingHorizontal: desktop ? 32 : 16, paddingTop: 16, flexGrow: 1 }]}
        onContentSizeChange={() => { if (follow.current) list.current?.scrollToEnd({ animated: false }); }}
        onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
          follow.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 44;
        }}>
        {desktop && (
          <Text testID="activity-title" accessibilityRole="header" numberOfLines={3}
            style={{ color: colors.text, fontSize: 22, lineHeight: 28, fontWeight: "600", marginBottom: 20 }}>
            {note.title.trim() || "Без названия"}
          </Text>
        )}
        {entries.length > limit && (
          <Pressable accessibilityRole="button" onPress={() => { follow.current = false; setLimit(n => n + 50); }}
            style={{ paddingVertical: 12, alignSelf: "center" }}>
            <Text style={{ color: colors.link }}>Предыдущие записи</Text>
          </Pressable>
        )}
        {!entries.length && (
          <View style={s.empty}>
            <Icon name="history" size={27} color={colors.muted} />
            <Text style={{ fontSize: 17, fontWeight: "600", color: colors.text }}>История задачи</Text>
            <Text style={[s.help, { color: colors.muted }]}>Здесь появятся комментарии, результаты работы и смены статуса.</Text>
          </View>
        )}
        {entries.slice(-limit).map(entry => <EventRow key={entry.id} entry={entry} colors={colors} save={save} error={setError} />)}
      </ScrollView>
      <View style={[s.column, { paddingHorizontal: desktop ? 24 : 10, paddingBottom: desktop ? 20 : 6, paddingTop: 5 }]}>
        {!!error && <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 13, paddingBottom: 8 }}>{error}</Text>}
        <View testID="comment-shell" style={[s.composer, { backgroundColor: colors.surface, borderColor: drag ? colors.accent : colors.line }]}>
          {!!draft.files.length && (
            <ScrollView horizontal keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 6 }}>
              {draft.files.map((file, i) => (
                <View key={i} style={[s.pending, { backgroundColor: colors.tool }]}>
                  <Text style={{ flexShrink: 1, color: colors.text }} numberOfLines={1} ellipsizeMode="middle">{file.name}</Text>
                  <IconButton name="x" size={15} compact={desktop} colors={colors} disabled={busy}
                    label={"Убрать " + file.name} keepTextFocus
                    onPress={() => patch({ files: draft.files.filter((_, n) => n !== i) })} />
                </View>
              ))}
            </ScrollView>
          )}
          <DraftInput testID="activity-input" ref={input} accessibilityLabel="Запись в активности" multiline
            placeholder={drag ? "Перетащи файлы сюда" : draft.result ? "Что получилось?" : "Комментарий…"}
            maxLength={activityTextLimit} placeholderTextColor={colors.muted} value={draft.text} editable={active && !busy}
            onChangeText={text => patch({ text })} onContentSizeChange={e => setHeight(e.nativeEvent.contentSize.height)}
            style={[s.input, { color: colors.text, height: Math.max(40, Math.min(110, height)) }]}
            {...(Platform.OS === "web" ? {
              onKeyPress: (event: { nativeEvent: { key: string }; preventDefault(): void }) => {
                const key = event.nativeEvent as KeyboardEvent;
                if (key.key === "Enter" && (key.metaKey || key.ctrlKey) && !key.isComposing && !key.repeat) {
                  event.preventDefault();
                  void send();
                }
              },
            } : Platform.OS === "macos" ? {
              enableFocusRing: false,
              pastedTypes: ["string", "image"],
              onPaste: ({ nativeEvent }: {
                nativeEvent: { dataTransfer?: { files?: { uri?: string }[] } };
              }) => {
                const files = nativeEvent.dataTransfer?.files;
                if (files?.length === 1 && files[0].uri) void attach(files[0].uri);
              },
              keyDownEvents: [{ key: "Enter", metaKey: true }],
              onKeyDown: ({ nativeEvent: key }: { nativeEvent: { key: string; metaKey?: boolean; repeat?: boolean } }) => {
                if (key.key === "Enter" && key.metaKey && !key.repeat) void send();
              },
            } : {})}
          />
          <View style={s.actions}>
            <IconButton name="paperclip" label="Прикрепить к записи" testID="activity-attach" colors={colors}
              disabled={!active || busy} compact={desktop} keepTextFocus onPress={() => void attach()} />
            <Pressable accessibilityRole="button" testID="activity-result" accessibilityLabel="Отметить как результат"
              accessibilityState={{ selected: draft.result }} {...webA11y({ pressed: draft.result })}
              disabled={!active || busy} onPress={() => patch({ result: !draft.result })}
              style={[s.result, { minHeight: desktop ? 30 : 44, backgroundColor: draft.result ? colors.limeSoft : "transparent" }]}>
              <Icon name={draft.result ? "circle-check" : "tag"} color={draft.result ? colors.accent : colors.muted} size={15} />
              <Text style={{ fontSize: 14, color: draft.result ? colors.accent : colors.muted }}>Результат</Text>
            </Pressable>
            <View style={{ flex: 1 }} />
            {desktop && <Text style={{ fontSize: 12, color: colors.muted, paddingHorizontal: 10 }}>{commandKey} ↵</Text>}
            <IconButton name="arrow-up" label="Отправить запись" colors={colors} testID="activity-send"
              compact={desktop} size={20} disabled={!enabled} keepTextFocus onPress={() => void send()}
              iconColor={enabled ? colors.onLime : colors.muted} style={{ backgroundColor: enabled ? colors.lime : colors.tool, borderRadius: 22 }} />
          </View>
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1, minHeight: 0, minWidth: 0 },
  hidden: { position: "absolute", opacity: 0, width: "100%", height: "100%" },
  column: { width: "100%", alignSelf: "center", maxWidth: 788 },
  tabs: { width: "100%", alignSelf: "center", maxWidth: 800, flexDirection: "row", alignItems: "stretch", paddingHorizontal: 16, gap: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  tab: { flexDirection: "row", alignItems: "center", paddingHorizontal: 4, gap: 7, borderBottomWidth: 2 },
  count: { fontSize: 12, fontWeight: "500", paddingVertical: 2, paddingHorizontal: 6, borderRadius: 8, overflow: "hidden" },
  empty: { flex: 1, justifyContent: "center", alignItems: "center", gap: 9, paddingVertical: 24 },
  help: { maxWidth: 280, textAlign: "center", fontSize: 15, lineHeight: 21 },
  event: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  line: { position: "absolute", top: 0, bottom: 0, left: 14, width: 1 },
  avatar: { width: 29, height: 29, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  eventBody: { flex: 1, minWidth: 0, paddingBottom: 22, gap: 6 },
  meta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 7, minHeight: 29 },
  comment: { fontSize: 16, lineHeight: 23 },
  file: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", maxWidth: "100%", minHeight: 44,
    paddingHorizontal: 12, borderRadius: 10, gap: 8 },
  composer: { padding: 6, gap: 4, borderRadius: 18, borderWidth: 1 },
  input: { paddingVertical: 8, paddingHorizontal: 10, fontSize: 16, lineHeight: 22, textAlignVertical: "top" },
  actions: { flexDirection: "row", alignItems: "center", gap: 4 },
  result: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, borderRadius: 12 },
  pending: { flexDirection: "row", alignItems: "center", paddingLeft: 10, maxWidth: 235, borderRadius: 12 },
});
