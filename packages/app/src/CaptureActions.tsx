import { useState } from "react";
import { Keyboard, Linking, Text } from "react-native";
import { Action, Field, Sheet } from "./Controls";
import { PhotoPreview } from "./PhotoViews";
import type { DailyCapture } from "./daily";
import type { Photos } from "./photos";
import type { NotesRepository } from "./repository";
import type { AppColors } from "./theme";

function linkIn(text: string) {
  const match = text.match(/https?:\/\/[^\s<>"\u0000-\u001f]+/i)?.[0].replace(/[,.!?;]+$/, "");
  if (!match) return null;
  // React Native's URL polyfill does not expose hostname on every host.
  const host = /^https?:\/\/([^/?#:@\\]+)(?::\d{1,5})?(?:[/?#]|$)/i.exec(match)?.[1];
  if (!host || /[%\u202a-\u202e\u2066-\u2069]/.test(host)) return null;
  return { hostname: host, href: match };
}

export function CaptureActions({
  item,
  day,
  colors,
  close,
  repository,
  photos,
  onOpen,
}: {
  item: DailyCapture;
  day: string;
  colors: AppColors;
  close: () => void;
  repository: NotesRepository;
  photos: Photos;
  onOpen: (id: string) => void;
}) {
  const [mode, setMode] = useState<"read" | "edit" | "delete">("read");
  const [text, setText] = useState(item.text);
  const [error, setError] = useState("");
  const link = item.kind === "text" ? linkIn(item.text) : null;
  const plain =
    item.node.type === "paragraph" &&
    item.node.content?.every((n) => n.type === "hardBreak" || (n.type === "text" && !n.marks?.length));
  const done = (ok: boolean) => {
    if (ok) {
      Keyboard.dismiss();
      close();
    } else setError("Сообщение изменилось. Открой его заново.");
  };
  return (
    <Sheet
      colors={colors}
      close={close}
      title={mode === "delete" ? "Убрать из инбокса?" : mode === "edit" ? "Изменить сообщение" : "Сообщение"}
    >
      {item.photoId && <PhotoPreview store={photos} id={item.photoId} active colors={colors} full />}
      {mode === "edit" ? (
        <Field
          autoFocus
          testID="capture-edit-text"
          multiline
          accessibilityLabel="Текст сообщения"
          colors={colors}
          value={text}
          onChangeText={setText}
          style={{ minHeight: 110, textAlignVertical: "top" }}
        />
      ) : (
        <Text
          style={{ color: colors.text, fontSize: 17, lineHeight: 24 }}
          selectable
          numberOfLines={mode === "delete" ? 3 : undefined}
        >
          {item.text}
        </Text>
      )}
      {Boolean(error) && (
        <Text accessibilityRole="alert" style={{ color: colors.danger }}>
          {error}
        </Text>
      )}
      {mode === "read" && (
        <>
          {link && (
            <Action
              label={"Открыть " + link.hostname}
              colors={colors}
              icon="arrow-up-right"
              testID="capture-link"
              onPress={() =>
                void Linking.openURL(link.href).catch(() => setError("Не удалось открыть ссылку."))
              }
            />
          )}
          {!item.noteId && (
            <Action
              label="Продолжить в заметке"
              detail="В инбоксе останется ссылка"
              colors={colors}
              icon="file-text"
              testID="promote-capture"
              onPress={() => {
                const id = repository.promoteCapture(day, item.id);
                done(Boolean(id));
                if (id) onOpen(id);
              }}
            />
          )}
          {item.node.type === "paragraph" && (
            <Action
              label="Перенести в задачи дня"
              colors={colors}
              icon="list-checks"
              testID="capture-task"
              onPress={() => done(repository.captureToTask(day, item.id, item.node))}
            />
          )}
          {plain && (
            <Action
              label="Редактировать"
              colors={colors}
              icon="square-pen"
              testID="edit-capture"
              onPress={() => setMode("edit")}
            />
          )}
          <Action
            label="Убрать из инбокса"
            danger
            colors={colors}
            icon="trash2"
            testID="remove-capture"
            onPress={() => setMode("delete")}
          />
        </>
      )}
      {mode === "edit" && (
        <Action
          primary
          label="Сохранить"
          colors={colors}
          disabled={!text.trim()}
          testID="capture-save"
          onPress={() => done(repository.changeCapture(day, item.id, text, item.node))}
        />
      )}
      {mode === "delete" && (
        <>
          <Text style={{ color: colors.muted }}>
            {item.noteId ? "Сама заметка сохранится." : "Сообщение можно будет найти в истории заметки дня."}
          </Text>
          <Action
            label="Убрать"
            danger
            colors={colors}
            icon="trash2"
            testID="confirm-remove-capture"
            onPress={() => done(repository.changeCapture(day, item.id, null, item.node))}
          />
        </>
      )}
      {mode !== "read" && <Action label="Отмена" colors={colors} onPress={() => setMode("read")} />}
    </Sheet>
  );
}
