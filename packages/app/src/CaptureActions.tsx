import { captureDeletion, fragmentText, resolveCapture } from "./trash";
import { useState } from "react";
import { LinkChoices } from "./LinkChoices";
import { documentLinks } from "../../editor/src/external-links";
import { Keyboard, Text } from "react-native";
import { Action, DialogActions, Field, Sheet } from "./Controls";
import { PhotoPreview } from "./PhotoViews";
import { dailyNoteDate, noteIsFavorite, type DailyCapture } from "./daily";
import { assets, deliveryLabels, messageDelivery, type DeliveryContext } from "./delivery";
import { normalize, sourceLabel, type OpenSource } from "./library";
import type { Photos } from "./photos";
import type { NotesRepository } from "./repository";
import type { Note } from "./model";
import { equal } from "./merge";
import type { DragPoint } from "./horizontal";
import type { AppColors } from "./theme";

export function CaptureActions({
  item,
  point,
  deleting,
  target,
  recording,
  onDeleted,
  day,
  colors,
  close,
  repository,
  photos,
  onOpen,
  delivery,
  onRetry,
}: {
  item: DailyCapture;
  point?: DragPoint;
  deleting?: boolean;
  target?: Note;
  recording?: boolean;
  onDeleted: (id: string) => void;
  day: string;
  colors: AppColors;
  close: () => void;
  repository: NotesRepository;
  photos: Photos;
  onOpen: OpenSource;
  delivery?: DeliveryContext;
  onRetry?: () => void;
}) {
  const [mode, setMode] = useState<"read" | "edit" | "delete" | "file" | "unlink">(deleting ? "delete" : "read");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(16);
  const [text, setText] = useState(item.text);
  const [error, setError] = useState("");
  const targets = repository.getSnapshot().notes.filter((note) => !dailyNoteDate(note));
  const { kind, fragment } = resolveCapture(item, day, target);
  const liveDay = repository.getSnapshot().notes.find(note => dailyNoteDate(note) === day);
  const liveTarget = targets.find(note => note.id === item.noteId);
  const liveFragment = resolveCapture(item, day, liveTarget).fragment;
  const status = liveDay && (!item.noteId || liveTarget) && messageDelivery(
    repository, liveDay, item.id, delivery, assets(liveFragment ?? liveTarget?.content ?? item.node),
    liveTarget, !!liveFragment,
  );
  const image = item.photoId || (fragment?.type === "photo" ? fragment.attrs?.photoId : undefined);
  const unlink = mode === "unlink" || kind === "unlink";
  const confirming = mode === "delete" || mode === "unlink";
  const remove = captureDeletion(unlink ? "unlink" : kind, target);
  const erase = () => {
    if (unlink) {
      const current = item.noteId && repository.getSnapshot().notes.find(note => note.id === item.noteId);
      if (!equal(target?.content, current && current.content)) return done(false);
      return done(repository.changeCapture(day, item.id, null, item.node));
    }
    if (recording) return;
    const id = repository.deleteCapture(day, item, kind, target);
    if (id) onDeleted(id);
    done(!!id);
  };
  const results =
    mode === "file"
      ? targets
          .filter((note) => normalize(sourceLabel(note)).includes(normalize(query)))
          .sort((a, b) => Number(noteIsFavorite(b)) - Number(noteIsFavorite(a)))
      : [];
  const move = (targetId?: string) => {
    const id = repository.promoteCapture(day, item.id, item.node, targetId);
    if (!id) {
      setError("Не удалось перенести сообщение. Проверь заметку и открой сообщение заново.");
      return;
    }
    done(true);
    onOpen(id, targetId ? { captureId: item.id } : undefined);
  };
  const links = documentLinks(fragment ?? item.node);
  const empty = item.kind === "text" && !item.text.trim();
  const canEdit =
    item.node.type === "paragraph" &&
    (item.node.content ?? []).every((n) =>
      n.type === "hardBreak" || (n.type === "text" && (!n.marks?.length || (empty && !n.text?.trim()))));
  const done = (ok: boolean) => {
    if (ok) {
      Keyboard.dismiss();
      close();
    } else setError("Сообщение изменилось. Открой его заново.");
  };
  if (mode === "file")
    return (
      <Sheet colors={colors} title="Добавить в заметку" close={close}>
        <Field
          colors={colors}
          draft
          autoFocus
          placeholder="Найти по названию"
          accessibilityLabel="Найти по названию"
          autoCorrect={false}
          testID="capture-note-search"
          value={query}
          onChangeText={(value) => {
            setQuery(value);
            setLimit(16);
          }}
        />
        <Text style={{ color: colors.muted }}>
          Сообщение добавится в конец заметки. В инбоксе останется ссылка.
        </Text>
        {!!error && (
          <Text accessibilityRole="alert" style={{ color: colors.danger }}>
            {error}
          </Text>
        )}
        {!results.length && <Text style={{ color: colors.muted }}>Нет совпадений</Text>}
        {results.slice(0, limit).map((note) => (
          <Action
            key={note.id}
            colors={colors}
            label={sourceLabel(note)}
            icon={noteIsFavorite(note) ? "pin" : "file-text"}
            testID={"capture-target-" + note.id}
            onPress={() => move(note.id)}
          />
        ))}
        {results.length > limit && (
          <Action colors={colors} label="Показать ещё" onPress={() => setLimit((n) => n + 32)} />
        )}
        <Action
          colors={colors}
          label="Назад"
          onPress={() => {
            setMode("read");
            setError("");
          }}
        />
      </Sheet>
    );
  return (
    <Sheet
      colors={colors}
      close={close}
      menu={point && mode === "read" && !image ? { point, held: false } : undefined}
      title={
        confirming
          ? remove.title
          : mode === "edit"
            ? "Изменить сообщение"
            : fragment
              ? "Фрагмент заметки"
              : item.noteId
                ? "Заметка"
                : "Сообщение"
      }
    >
      {fragment && target && (
        <Text style={{ color: colors.muted }} numberOfLines={2}>
          В заметке «{target.title.trim() || "Без названия"}»
        </Text>
      )}
      {image && <PhotoPreview store={photos} id={image} active colors={colors} full />}
      {mode === "edit" ? (
        <Field
          autoFocus
          draft
          testID="capture-edit-text"
          multiline
          accessibilityLabel="Текст сообщения"
          colors={colors}
          value={text}
          onChangeText={setText}
          style={{ minHeight: 110, textAlignVertical: "top" }}
        />
      ) : image && !(fragment ?? item.node).attrs?.caption ? null : (
        <Text
          style={{ color: colors.text, fontSize: 17, lineHeight: 24 }}
          selectable
          numberOfLines={confirming ? 3 : undefined}
        >
          {empty ? "Пустое сообщение" : fragment ? fragmentText(fragment) : target?.title || item.text}
        </Text>
      )}
      {Boolean(error) && (
        <Text accessibilityRole="alert" style={{ color: colors.danger }}>
          {error}
        </Text>
      )}
      {mode === "read" && (
        <>
          {status && <Text style={{ color: status === "failed" ? colors.danger : colors.muted }}>
            {deliveryLabels[status]}
          </Text>}
          {delivery && onRetry && (status === "failed" || status === "local") && (
            <Action colors={colors} label="Повторить синхронизацию" icon="refresh-cw" onPress={onRetry} />
          )}
          {!!links.length && <LinkChoices links={links} colors={colors} testID="capture-link" />}
          {target && (
            <>
              <Action
                label="Открыть заметку"
                icon="file-text"
                colors={colors}
                onPress={() => {
                  close();
                  onOpen(target.id, { captureId: item.id });
                }}
              />
              <Action
                label={noteIsFavorite(target) ? "Открепить" : "Закрепить"}
                icon={noteIsFavorite(target) ? "pin-off" : "pin"}
                colors={colors}
                onPress={() => {
                  repository.updateNoteMetadata(target.id, { favorite: !noteIsFavorite(target) });
                  close();
                }}
              />
            </>
          )}
          {!empty && !item.noteId && (
            <Action
              label="Продолжить в заметке"
              detail="В инбоксе останется ссылка"
              colors={colors}
              icon="file-text"
              testID="promote-capture"
              onPress={() => move()}
            />
          )}
          {!empty && !item.noteId && targets.length > 0 && (
            <Action
              label="Добавить в заметку"
              colors={colors}
              icon="plus"
              testID="file-capture"
              onPress={() => setMode("file")}
            />
          )}
          {!empty && item.node.type === "paragraph" && (
            <Action
              label="Перенести в задачи дня"
              colors={colors}
              icon="list-checks"
              testID="capture-task"
              onPress={() => done(repository.captureToTask(day, item.id, item.node))}
            />
          )}
          {canEdit && (
            <Action
              label="Редактировать"
              colors={colors}
              icon="square-pen"
              testID="edit-capture"
              onPress={() => setMode("edit")}
            />
          )}
          {item.noteId && kind !== "unlink" && (
            <Action
              label="Убрать из инбокса"
              detail="Оставить заметку без изменений"
              colors={colors}
              icon="inbox"
              testID="unlink-capture"
              onPress={() => setMode("unlink")}
            />
          )}
          <Action
            label={remove.label}
            danger={kind !== "unlink"}
            colors={colors}
            icon={kind === "unlink" ? "inbox" : "trash2"}
            testID="remove-capture"
            onPress={() => setMode("delete")}
          />
        </>
      )}
      {confirming && (
        <Text style={{ color: colors.muted }}>
          {recording && !unlink ? "Сначала заверши запись встречи." : remove.detail}
        </Text>
      )}
      {mode !== "read" && (
        <DialogActions colors={colors} cancelID="cancel-remove-capture"
          cancel={() => (deleting || confirming ? close() : setMode("read"))}>
          {mode === "edit" && (
            <Action primary label="Сохранить" colors={colors} disabled={!text.trim()}
              testID="capture-save" onPress={() => done(repository.changeCapture(day, item.id, text, item.node))} />
          )}
          {confirming && (
            <Action label={unlink ? "Убрать" : "В корзину"} danger={!unlink}
              disabled={!!error || (!!recording && !unlink)} colors={colors}
              icon={unlink ? "inbox" : "trash2"} testID="confirm-remove-capture" onPress={erase} />
          )}
        </DialogActions>
      )}
    </Sheet>
  );
}
