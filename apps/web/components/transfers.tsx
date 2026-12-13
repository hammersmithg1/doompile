"use client";
import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { Action, Choice, controls } from "../../../packages/app/src/Controls";
import { appColors } from "../../../packages/app/src/theme";
import { localDateKey } from "../../../packages/app/src/daily";
import type { Photos } from "../../../packages/app/src/photos";
import type { NotesRepository } from "../../../packages/app/src/repository";
import type { ImportPlan } from "../lib/client/import-package";

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.download = name;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function Transfers({
  repository,
  photos,
  userId,
  onAudioReady,
  dark,
}: {
  repository: NotesRepository;
  photos: Photos;
  userId: string;
  onAudioReady: () => void;
  dark: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const colors = appColors(dark);
  const [preview, setPreview] = useState<ImportPlan | null>(null);
  const [status, setStatus] = useState("");
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [details, setDetails] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const busy = Boolean(progress);
  const notes = repository.getSnapshot().notes;
  const total = preview ? preview.notes.length + preview.messages.length : 0;
  const choose = async (files: File[]) => {
    if (!files.length || busy) return;
    setPreview(null);
    setDetails(false);
    setStatus("");
    setError("");
    setProgress("Читаю файлы…");
    try {
      const { inspectImport, preparePictures } = await import("../lib/client/import-package");
      const data = await inspectImport(files, repository.getSnapshot().notes, (n) =>
        setProgress("Проверяю голосовые · " + n),
      );
      await preparePictures(data, (n, total) => setProgress("Проверяю фото · " + n + " из " + total));
      setPreview(data);
    } catch (reason) {
      setError(
        reason instanceof Error && /[А-Яа-я]/.test(reason.message)
          ? reason.message
          : "Не удалось открыть файлы. Проверь формат экспорта.",
      );
    } finally {
      setProgress("");
    }
  };
  const submit = async () => {
    if (!preview || busy) return;
    setError("");
    setProgress("Сохраняю…");
    try {
      const { commitImport } = await import("../lib/client/import-package");
      const count = await commitImport(preview, repository, photos, userId, (n) =>
        setProgress("Вложения · " + n + " из " + (preview.images.size + preview.voices.length)),
      );
      if (preview.voices.length) onAudioReady();
      setStatus("Добавлено на устройство · " + count + ". Статус синхронизации виден выше.");
      setPreview(null);
    } catch {
      setError(
        "Импорт прервался. Проверь доступное место и файлы. При повторе сохранённые записи будут пропущены.",
      );
    } finally {
      setProgress("");
    }
  };
  const save = async (kind: "notes" | "media" | "calendar") => {
    if (busy) return;
    setError("");
    setStatus("");
    setProgress("Собираю файлы…");
    try {
      const prefix = "Doompile-" + localDateKey();
      if (kind === "calendar") {
        const { exportCalendar } = await import("../lib/client/calendar");
        download(prefix + ".ics", new Blob([exportCalendar(notes)], { type: "text/calendar;charset=utf-8" }));
      } else {
        const { exportPackage } = await import("../lib/client/export-package");
        const blob = await exportPackage(notes, photos, userId, kind === "media", (n, total) =>
          setProgress("Вложения · " + n + " из " + total),
        );
        download(prefix + ".zip", blob);
      }
    } catch {
      setError("Не удалось собрать архив. Проверь синхронизацию вложений или скачай только текст.");
    } finally {
      setProgress("");
    }
  };
  return (
    <View style={{ marginTop: 25, gap: 8 }}>
      <Text style={{ color: colors.muted, fontSize: 13 }}>Перенос данных</Text>
      <input
        type="file"
        ref={input}
        multiple
        hidden
        accept=".zip,.md,.markdown,.txt,.csv,.ics,.json,.png,.jpg,.jpeg,.webp,.heic,.heif,.gif"
        data-testid="import-files"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files || []);
          event.currentTarget.value = "";
          void choose(files);
        }}
      />
      <Action
        label="Выбрать файлы для переноса"
        icon="file-archive"
        colors={colors}
        disabled={busy}
        testID="select-import"
        onPress={() => input.current?.click()}
      />
      <Text style={[controls.subtitle, { color: colors.muted }]}>
        Архив Notion с подстраницами в Markdown и CSV, календарь ICS, заметки TXT или экспорт «Избранного»
        Telegram в JSON. Для переноса фото и голосовых выбери ZIP с result.json и вложениями. До 120 МБ за
        раз.
      </Text>
      <Text style={[controls.caption, { color: colors.muted }]}>
        Предпросмотр работает в этом браузере. Данные попадут в Doompile после подтверждения.
      </Text>
      {preview && (
        <View
          testID="import-preview"
          style={{ padding: 16, borderRadius: 18, gap: 10, backgroundColor: colors.tool }}
        >
          <Text style={{ fontWeight: "600", color: colors.text, fontSize: 19 }}>Перед переносом</Text>
          <Text style={[controls.subtitle, { color: colors.text }]}>
            {"Заметки · " +
              (preview.notes.length - preview.meetings) +
              "\nВстречи · " +
              preview.meetings +
              "\nСообщения · " +
              preview.messages.length +
              "\nФото · " +
              preview.images.size +
              (preview.voices.length ? "\nГолосовые · " + preview.voices.length : "") +
              "\nУже есть · " +
              preview.duplicates}
          </Text>
          {preview.meetings > 0 && (
            <Text style={[controls.caption, { color: colors.muted }]}>
              Время встреч приводится к часовому поясу устройства. Повторы идут по местному времени.
              Приглашения и оповещения из файла не переносятся.
            </Text>
          )}
          {preview.notes.slice(0, 5).map((note) => (
            <Text key={note.id} numberOfLines={1} style={{ color: colors.text, fontSize: 15 }}>
              {note.title}
            </Text>
          ))}
          {preview.notes.length > 5 && (
            <Text style={{ color: colors.muted }}>И ещё {preview.notes.length - 5}</Text>
          )}
          {preview.problems > 0 && (
            <Action
              label={"Что изменится или пропустится · " + preview.problems}
              colors={colors}
              icon="chevron-right"
              testID="import-warnings"
              onPress={() => setDetails(!details)}
            />
          )}
          {details &&
            preview.warnings.map((value, i) => (
              <Text key={i} style={{ color: colors.muted, fontSize: 14, lineHeight: 20 }}>
                {value}
              </Text>
            ))}
          {details && preview.problems > preview.warnings.length && (
            <Text style={{ color: colors.muted }}>
              Показаны первые {preview.warnings.length} предупреждений.
            </Text>
          )}
          {total > 0 ? (
            <Action
              label={"Добавить · " + total}
              primary
              colors={colors}
              disabled={busy}
              testID="import-confirm"
              onPress={() => void submit()}
            />
          ) : (
            <Text style={{ color: colors.muted }}>Новых записей нет.</Text>
          )}
          <Action
            label="Закрыть"
            colors={colors}
            disabled={busy}
            testID="import-dismiss"
            onPress={() => setPreview(null)}
          />
        </View>
      )}
      <Action
        colors={colors}
        label="Выгрузить свои данные"
        icon="download"
        testID="show-export"
        disabled={busy || !notes.length}
        onPress={() => setExportOpen(!exportOpen)}
      />
      {exportOpen && (
        <>
          <Text style={[controls.caption, { color: colors.muted }]}>
            Текущие заметки в Markdown и JSON, календарь в ICS. В архив с файлами войдут фото и записи до 150
            МБ суммарно. История версий и удалённые заметки останутся в приложении.
          </Text>
          <View style={controls.wrap}>
            <Choice
              colors={colors}
              label="Только текст"
              testID="export-text"
              onPress={() => void save("notes")}
            />
            <Choice
              colors={colors}
              label="С файлами"
              testID="export-archive"
              onPress={() => void save("media")}
            />
            <Choice
              colors={colors}
              label="Календарь"
              testID="export-calendar"
              onPress={() => void save("calendar")}
            />
          </View>
        </>
      )}
      {Boolean(progress || status) && (
        <Text
          accessibilityLiveRegion="polite"
          testID="transfer-status"
          style={{ color: colors.text, fontSize: 15 }}
        >
          {progress || status}
        </Text>
      )}
      {Boolean(error) && (
        <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 15 }}>
          {error}
        </Text>
      )}
    </View>
  );
}
