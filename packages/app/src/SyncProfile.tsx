import { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { JSONContent } from "@tiptap/core";
import { Action, Choice } from "./Controls";
import { SettingsRow } from "./SettingsRow";
import { assets, deliveryIcons, deliveryLabels, type Delivery, type DeliveryContext } from "./delivery";
import { sourceLabel, type OpenSource } from "./library";
import type { Note } from "./model";
import { audioTime, type AudioRecording } from "./recording-types";
import type { RecordingController } from "./recordings";
import type { NotesRepository } from "./repository";
import type { AppColors } from "./theme";
import { inTrash } from "./trash";
import { Pressable, Icon, IconButton } from "./Ui";
import { uploadIssue, type UploadIssue, type UploadState } from "./uploads";

const time = new Intl.DateTimeFormat("ru", {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});

type Explanation = [reason: string, advice?: string];
const explanation: Record<UploadIssue | "absent", Explanation> = {
  access: ["Нет доступа.", "Войди в этот аккаунт ещё раз."],
  large: ["Файл слишком большой.", "Сохрани оригинал на устройстве."],
  format: ["Сервер не принял формат файла.", "Сохрани оригинал."],
  conflict: ["На сервере уже есть другая версия.", "Сохрани оригинал."],
  server: ["Сервер не принял файл.", "Повтори позже."],
  connection: ["Нет связи с сервером.", "Проверь подключение."],
  receipt: ["Сервер не подтвердил файл.", "Повтори отправку."],
  journal: ["Не удалось записать подтверждение.", "Проверь свободное место."],
  missing: ["Не удалось прочитать оригинал.", "Проверь файл на устройстве."],
  unavailable: ["Не удалось отправить файл.", "Повтори позже."],
  absent: ["Файла пока нет в облаке.", "Проверь устройство, где его создали."],
};
function noteIssue(status: number) {
  if (status === 426) return "Обнови Doompile для синхронизации.";
  if (status === 413) return "Сократи слишком большую заметку.";
  if (status === 400) return "Проверь содержимое заметки.";
  if (uploadIssue(status) === "access") return explanation.access.join(" ");
  return "Сервер не принял изменения. Повтори позже.";
}

const clock = new Intl.DateTimeFormat("ru", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
type MediaState = UploadState | "checking" | "absent";
type Target = { note: Note; at?: string; durationMs?: number };
type Item = {
  id: string;
  title: string;
  note?: Note;
  detail?: string;
  exportReason?: string;
  failed?: boolean;
  exportable?: boolean;
};
type Section = {
  kind: "notes" | "photo" | "audio";
  label: string;
  detail: string;
  state: Delivery;
  items: Item[];
  lastConfirmed?: number;
};

function mediaIssue(state: MediaState, local: boolean, file?: AudioRecording): Explanation | undefined {
  if (file) {
    if (file.bytes === 0) return ["В записи нет аудиоданных."];
    if (file.playable === false) return ["Запись не воспроизводится.", "Попробуй сохранить оригинал."];
    return ["Не удалось добавить запись в заметки.", "Повтори попытку."];
  }
  if (state === "sending" || state === "queued" || state === "checking") return;
  if (!local && state !== "absent" && state !== "access" && state !== "connection")
    return ["Не удалось проверить файл в облаке.", "Повтори проверку позже."];
  return explanation[state];
}

function media(context: DeliveryContext | undefined, kind: "photo" | "audio", targets: Map<string, Target>,
  retained: AudioRecording[] = []): Section {
  const queue = context?.[kind];
  const pending = new Map<string, MediaState>(queue?.items);
  for (const { asset, state } of context?.checks.unresolved() ?? []) {
    if (asset.kind === kind && state !== "confirmed" && !pending.has(asset.id) &&
      !queue?.confirmed.has(asset.id)) pending.set(asset.id, state);
  }
  const originals = new Map(retained.map(file => [file.id, file]));
  for (const id of originals.keys()) pending.set(id, "queued");
  const items: Item[] = [];
  let sending = 0, archived = 0, checking = !!queue && !queue.checked;
  for (const [id, state] of pending) {
    if (state === "sending") sending++;
    if (state === "checking") checking = true;
    const file = originals.get(id);
    // HEAD failures on a second device don't imply a local original.
    const local = !!file || !!queue?.items.has(id);
    const issue = mediaIssue(state, local, file);
    const target = targets.get(kind + ":" + id);
    const note = target?.note;
    const trashed = note && inTrash(note);
    if (trashed) archived++;
    const at = file?.startedAt ?? target?.at;
    const started = typeof at === "string" ? Date.parse(at) : NaN;
    const duration = file?.durationMs ?? target?.durationMs;
    const source = trashed ? "В корзине" : note ? sourceLabel(note) :
      kind === "photo" ? "Вложение" : file?.kind === "voice" ? "Голосовое" : file ? "Встреча" : "Аудио";
    const title = [
      Number.isFinite(started) && (note && !trashed ? clock : time).format(started),
      kind === "audio" && duration && Number.isFinite(duration) && audioTime(duration),
      source,
    ].filter(Boolean).join(" · ");
    items.push({
      id, title, note: trashed ? undefined : note, failed: !!issue,
      detail: issue?.join(" ") ?? (state === "sending" ? deliveryLabels.sending :
        state === "checking" ? deliveryLabels.checking : "На устройстве. Повторим при подключении."),
      exportReason: state === "missing" ? undefined : issue?.[0],
      exportable: kind === "audio" && local && file?.bytes !== 0,
    });
  }
  const state = queue?.unreadable || items.some(item => item.failed) ? "failed" :
    sending ? "sending" : checking ? "checking" :
    pending.size ? "local" : "confirmed";
  const detail = [
    ...(queue?.unreadable ? ["Не удалось проверить всю очередь. Проверь хранилище и повтори."] : []),
    ...(!pending.size && !queue?.unreadable ? [checking ? "Проверяем очередь…" : "Очередь пуста"] : []),
    ...(originals.size ? ["Не добавлено в заметки · " + originals.size] : []),
    ...(pending.size > originals.size ? ["Ожидают подтверждения · " + (pending.size - originals.size)] : []),
    ...(sending ? ["Отправляется · " + sending] : []),
    ...(archived ? ["В корзине · " + archived + ". Можно восстановить."] : []),
  ].join("\n");
  return { kind, label: kind === "photo" ? "Фото и файлы" : "Аудио", state, detail, items, lastConfirmed: queue?.lastConfirmed };
}

type Actions = { colors: AppColors; onOpen: OpenSource; recordings?: RecordingController | null };

function TransferItem({ item, kind, colors, onOpen, recordings }: Actions & { item: Item; kind: Section["kind"] }) {
  const { id, title, note, detail } = item;
  const [exporting, setExporting] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const message = unavailable
    ? [item.exportReason, "Не удалось открыть оригинал. Проверь файл на устройстве."].filter(Boolean).join(" ")
    : detail;
  const caption = <Text style={{ color: note ? colors.link : colors.text, flexShrink: 1, lineHeight: 20 }}
    numberOfLines={2}>{title}</Text>;
  return (
    <View testID={"sync-item-" + kind}>
      <View style={styles.row}>
        {note ? (
          <Pressable accessibilityRole="button" accessibilityLabel={title}
            testID={"sync-open-" + kind}
            onPress={() => onOpen(note.id, kind === "notes" ? undefined : { assetId: id })}
            style={({ pressed }) => [styles.link, { opacity: pressed ? 0.6 : 1 }]}>
            {caption}
            <Icon name="chevron-right" color={colors.muted} size={16} />
          </Pressable>
        ) : <View style={styles.link}>{caption}</View>}
        {item.exportable && recordings && (
          <IconButton name="arrow-down-to-line" colors={colors} testID="sync-export-audio"
            label={"Сохранить оригинал, " + title} disabled={exporting}
            onPress={async () => {
              setExporting(true);
              setUnavailable(!(await recordings.exportRecording(id, { inline: true })));
              setExporting(false);
            }} />
        )}
      </View>
      {!!message && <Text accessibilityRole={unavailable ? "alert" : undefined}
        style={[styles.info, { color: item.failed || unavailable ? colors.danger : colors.muted }]}>{message}</Text>}
    </View>
  );
}

function Group({ section, colors, onOpen, recordings }: Actions & { section: Section }) {
  const [limit, setLimit] = useState(3);
  const { kind, state, detail, items, label, lastConfirmed } = section;
  const last = lastConfirmed !== undefined ? "Последнее подтверждение · " + time.format(lastConfirmed) : "";
  return (
    <View testID={"sync-" + kind} style={styles.group}>
      <Icon name={deliveryIcons[state]} color={state === "failed" ? colors.danger : colors.muted} size={19} />
      <View style={styles.body}>
        <View accessible accessibilityLabel={[label, detail, last].filter(Boolean).join("\n")} style={{ gap: 3 }}>
          <Text style={{ color: colors.text, fontSize: 16, fontWeight: "500" }}>{label}</Text>
          <Text style={[styles.info, { color: colors.muted }]}>{detail}</Text>
          {!!last && <Text style={[styles.info, { color: colors.muted }]}>{last}</Text>}
        </View>
        {items.slice(0, limit).map(item => (
          <TransferItem key={item.id} kind={kind} item={item} colors={colors} onOpen={onOpen} recordings={recordings} />
        ))}
        {items.length > limit && <Choice colors={colors} label="Показать ещё" onPress={() => setLimit(n => n + 10)} />}
      </View>
    </View>
  );
}

export function SyncProfile({ repository, context, colors, onRetry, retrying, onOpen, recordings, retained }: Actions & {
  repository: NotesRepository;
  context?: DeliveryContext;
  retained?: AudioRecording[];
  onRetry: () => void;
  retrying: boolean;
}) {
  const { notes, trash, status } = repository.getSnapshot();
  const summary = repository.transferSummary();
  const pending = new Set(summary.pending);
  const needsLinks = !!(retained?.length || context?.audio.items.size || context?.photo.items.size ||
    context?.checks.unresolved().length);
  const targets = useMemo(() => {
    const index = new Map<string, Target>();
    // Two messages can share the same day. Keep the time of the exact
    // attachment and prefer a visible reference over one in Trash.
    function visit(node: JSONContent, note: Note) {
      const attrs = node.attrs;
      if (attrs) for (const kind of ["audio", "photo"]) {
        const id = attrs[kind + "Id"];
        if (typeof id !== "string" || index.has(kind + ":" + id)) continue;
        index.set(kind + ":" + id, { note, at: attrs.startedAt ?? attrs.capturedAt, durationMs: attrs.durationMs });
      }
      node.content?.forEach(child => visit(child, note));
    }
    if (needsLinks) for (const note of [...notes, ...trash]) {
      visit(note.content, note);
      for (const { id, kind } of assets(note.content)) {
        const key = kind + ":" + id;
        if (!index.has(key)) index.set(key, { note });
      }
    }
    return index;
  }, [needsLinks, notes, trash]);
  const archived = trash.filter(note => pending.has(note.id)).length;
  const saved = status === "saved";
  const local = saved ? (retained?.length ? "Заметки сохранены на устройстве" : "Сохранено на устройстве") : status === "error" ?
    "Не удалось сохранить. Проверь свободное место." : "Сохраняем на устройстве…";
  const documents: Section = {
    kind: "notes", label: "Заметки", lastConfirmed: summary.lastConfirmed,
    state: summary.responseStatus || status === "error" ? "failed" : status === "saving" ? "saving" :
      summary.sending ? "sending" : !saved ? "local" : "confirmed",
    detail: [
      saved ? "Синхронизировано" :
        summary.responseStatus ? noteIssue(summary.responseStatus) :
          status === "offline" ? (summary.sending ? "Отправляем…" : "На устройстве. Проверь подключение.") : local,
      ...(pending.size ? ["Ожидают подтверждения · " + pending.size] : []),
      ...(archived ? ["В корзине · " + archived + ". Можно восстановить."] : []),
    ].join("\n"),
    items: notes.filter(note => pending.has(note.id)).map(note => ({ id: note.id, note, title: sourceLabel(note) })),
  };
  const sections = context ? [documents, media(context, "photo", targets)] : [];
  if (context || retained?.length) sections.push(media(context, "audio", targets, retained));
  const allDone = sections.every(group => group.state === "confirmed");
  const heading = !context ? local + (saved ? ". " : " ") + "Облако не подключено." : retrying ? "Синхронизируем…" :
    allDone ? "Синхронизировано" : "Синхронизация не завершена";
  const failed = status === "error" || sections.some(section => section.state === "failed");
  const [expanded, setExpanded] = useState(failed);
  // Surface a new failure without making a healthy profile a diagnostics
  // screen. Keep it open after retry so the user sees the confirmation.
  useEffect(() => {
    if (failed) setExpanded(true);
  }, [failed]);
  const hasQueue = !!context || status === "error" || !!retained?.length;
  return (
    <>
      <SettingsRow colors={colors} label={context ? "Заметки и файлы" : "Хранение заметок"}
        tile="sync" icon={context ? "cloud" : "folder"} testID="settings-sync"
        detail={heading} detailID="profile-save-status" alert={failed}
        expanded={hasQueue ? expanded : undefined}
        onPress={hasQueue ? () => setExpanded(value => !value) : undefined} />
      {expanded && hasQueue && (
        <View style={{ paddingHorizontal: 20, paddingBottom: 8 }}>
          {sections.map(section => <Group key={section.kind} section={section} colors={colors}
            onOpen={onOpen} recordings={recordings} />)}
          <Action testID="sync-retry" icon="refresh-cw" colors={colors} disabled={retrying}
            label={retrying ? (context ? "Синхронизируем…" : "Сохраняем…") : !context ? "Повторить сохранение" :
              allDone ? "Синхронизировать" : "Повторить синхронизацию"} onPress={onRetry} />
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  group: { flexDirection: "row", alignItems: "flex-start", marginTop: 16, gap: 12 },
  body: { flex: 1, minWidth: 0, gap: 3 },
  row: { flexDirection: "row", alignItems: "center", gap: 4 },
  link: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44 },
  info: { fontSize: 13, lineHeight: 18 },
});
