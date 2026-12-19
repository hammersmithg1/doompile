import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Action, Choice } from "./Controls";
import { assets, deliveryIcons, deliveryLabels, type Delivery, type DeliveryContext } from "./delivery";
import { sourceLabel, type OpenSource } from "./library";
import type { Note } from "./model";
import type { NotesRepository } from "./repository";
import type { AppColors } from "./theme";
import { inTrash } from "./trash";
import { Icon } from "./Ui";
import { uploadIssue, type UploadIssue, type UploadState } from "./uploads";

const time = new Intl.DateTimeFormat("ru", {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});

const explanation: Record<UploadIssue | "absent", string> = {
  access: "Нет доступа. Войди в этот аккаунт ещё раз.",
  large: "Файл слишком большой. Сохрани оригинал на устройстве.",
  format: "Сервер не принял формат файла. Сохрани оригинал.",
  conflict: "На сервере уже есть другая версия. Сохрани оригинал.",
  server: "Сервер не принял файл. Повтори позже.",
  connection: "Нет связи с сервером. Проверь подключение.",
  receipt: "Сервер не подтвердил файл. Повтори отправку.",
  journal: "Не удалось записать подтверждение. Проверь свободное место.",
  missing: "Не удалось прочитать оригинал. Проверь файл на устройстве.",
  unavailable: "Не удалось отправить файл. Повтори позже.",
  absent: "Файла пока нет в облаке. Проверь устройство, где его создали.",
};
function noteIssue(status: number) {
  if (status === 426) return "Обнови Doompile для синхронизации.";
  if (status === 413) return "Сократи слишком большую заметку.";
  if (status === 400) return "Проверь содержимое заметки.";
  if (uploadIssue(status) === "access") return explanation.access;
  return "Сервер не принял изменения. Повтори позже.";
}

type Problem = { id: string; state: UploadState | "checking" | "absent" };
type Destination = { note: Note; assetId?: string };
type Section = {
  kind: "notes" | "photo" | "audio";
  label: string;
  detail: string;
  state: Delivery;
  links: { id: string; target: Destination; detail?: string }[];
  lastConfirmed?: number;
};

function media(context: DeliveryContext, kind: "photo" | "audio", targets: Map<string, Note>): Section {
  const queue = context[kind];
  const pending: Problem[] = Array.from(queue.items, ([id, state]) => ({ id, state }));
  for (const { asset, state } of context.checks.unresolved()) {
    if (asset.kind === kind && state !== "confirmed" && !queue.items.has(asset.id) &&
      !queue.confirmed.has(asset.id)) pending.push({ id: asset.id, state });
  }
  const descriptions = new Set<string>();
  const links: Section["links"] = [];
  let sending = 0, archived = 0, checking = !queue.checked;
  if (queue.unreadable) descriptions.add("Очередь недоступна. Проверь хранилище и повтори.");
  for (const { id, state } of pending) {
    if (state === "sending") sending++;
    if (state === "checking") checking = true;
    const issue = state === "sending" || state === "queued" || state === "checking" ? undefined : explanation[state];
    if (issue) descriptions.add(issue);
    const note = targets.get(id);
    if (note && inTrash(note)) archived++;
    else if (note) links.push({
      id, target: { note, assetId: id },
      detail: issue ? deliveryLabels.failed : state === "sending" ? deliveryLabels.sending :
        state === "checking" ? deliveryLabels.checking : deliveryLabels.local,
    });
  }
  const state = descriptions.size ? "failed" : sending ? "sending" : checking ? "checking" :
    pending.length ? "local" : "confirmed";
  const detail = [
    ...(pending.length ? ["Ожидают подтверждения · " + pending.length] :
      !queue.unreadable ? [checking ? "Проверяем очередь…" : "Очередь пуста"] : []),
    ...(sending ? ["Отправляется · " + sending] : []),
    ...(archived ? ["В корзине · " + archived + ". Можно восстановить. Отправка продолжится."] : []),
    ...descriptions,
    ...(state === "local" ? ["На устройстве. Повторим при подключении."] : []),
  ].join("\n");
  return { kind, label: kind === "photo" ? "Фото" : "Аудио", state, detail, links, lastConfirmed: queue.lastConfirmed };
}

function Group({ section, colors, onOpen }: { section: Section; colors: AppColors; onOpen: OpenSource }) {
  const [limit, setLimit] = useState(3);
  const { kind, state, detail, links, label, lastConfirmed } = section;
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
        {links.slice(0, limit).map(({ id, target: { note, assetId }, detail }) => (
          <Pressable key={id} accessibilityRole="button"
            testID={"sync-open-" + kind}
            onPress={() => onOpen(note.id, assetId ? { assetId } : undefined)}
            style={({ pressed }) => [styles.link, { opacity: pressed ? 0.6 : 1 }]}>
            <Text style={{ color: colors.link, flexShrink: 1, lineHeight: 20 }} numberOfLines={2}>
              {sourceLabel(note)}{detail && links.length > 1 ? " · " + detail : ""}
            </Text>
            <Icon name="chevron-right" color={colors.muted} size={16} />
          </Pressable>
        ))}
        {links.length > limit && <Choice colors={colors} label="Показать ещё" onPress={() => setLimit(n => n + 10)} />}
      </View>
    </View>
  );
}

export function SyncProfile({ repository, context, colors, onRetry, retrying, onOpen }: {
  repository: NotesRepository;
  context?: DeliveryContext;
  colors: AppColors;
  onRetry: () => void;
  retrying: boolean;
  onOpen: OpenSource;
}) {
  const { notes, trash, status } = repository.getSnapshot();
  const summary = repository.transferSummary();
  const pending = new Set(summary.pending);
  const needsLinks = context && !!(context.audio.items.size || context.photo.items.size ||
    context.checks.unresolved().length);
  const targets = useMemo(() => {
    const index = new Map<string, Note>();
    if (needsLinks) for (const note of [...notes, ...trash])
      for (const asset of assets(note.content)) if (!index.has(asset.id)) index.set(asset.id, note);
    return index;
  }, [needsLinks, notes, trash]);
  const archived = trash.filter(note => pending.has(note.id)).length;
  const saved = status === "saved";
  const local = saved ? "Сохранено на устройстве" : status === "error" ?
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
    links: notes.filter(note => pending.has(note.id)).map(note => ({ id: note.id, target: { note } })),
  };
  const sections = context ? [documents, media(context, "photo", targets), media(context, "audio", targets)] : [];
  const allDone = sections.every(group => group.state === "confirmed");
  const heading = !context ? local + (saved ? ". " : " ") + "Облако не подключено." : retrying ? "Синхронизируем…" :
    allDone ? "Синхронизировано" : "Синхронизация не завершена";
  return (
    <View>
      <View testID="profile-save-status" accessible accessibilityLabel={heading} accessibilityLiveRegion="polite">
        <Text style={[styles.info, { color: colors.muted }]}>{heading}</Text>
      </View>
      {sections.map(section => <Group key={section.kind} section={section} colors={colors} onOpen={onOpen} />)}
      {(context || status === "error") && (
        <Action testID="sync-retry" icon="refresh-cw" colors={colors} disabled={retrying}
          label={retrying ? "Синхронизируем…" : !context ? "Повторить сохранение" :
            allDone ? "Синхронизировать" : "Повторить синхронизацию"} onPress={onRetry} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { flexDirection: "row", alignItems: "flex-start", marginTop: 16, gap: 12 },
  body: { flex: 1, minWidth: 0, gap: 3 },
  link: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44 },
  info: { fontSize: 13, lineHeight: 18 },
});
