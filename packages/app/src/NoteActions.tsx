import { useWorkspaceView } from "./agent-screen";
import { useState, type ReactNode } from "react";
import { Text, View, type PressableProps } from "react-native";
import { Action, controls, DialogActions, Field, Sheet } from "./Controls";
import { Pressable, haptic, Icon } from "./Ui";
import type { RowDrag } from "./horizontal";
import { SwipeActions, useRowMenu } from "./SwipeActions";
import { SettingsRow } from "./SettingsRow";
import type { AppColors } from "./theme";
import type { NoteSummary } from "./types";
import type { NotesRepository } from "./repository";
import { normalize, dayLabel } from "./library";
import { dailyNoteDate, localDateKey } from "./daily";
import { noteDeletion, trashTitle } from "./trash";

export type NoteCommands = {
  pin: (id: string, value: boolean) => void;
  prepareDelete: (id: string) => () => void;
  child: (id: string) => void;
  asTask?: (id: string) => void;
  place?: import("./note-order").MoveNote;
  move?: (id: string) => void;
  copy?: (id: string) => void;
};

export function NoteActions({
  note,
  colors,
  open,
  commands,
  drag,
  children,
}: {
  note: NoteSummary;
  colors: AppColors;
  commands: NoteCommands;
  drag?: RowDrag;
  open: () => void;
  children: (props: PressableProps, canTap: () => boolean) => ReactNode;
}) {
  const { menu, close, show, run, onHold } = useRowMenu(() => ({
    note, requestDelete: commands.prepareDelete(note.id),
  }));
  const favorite = note.favorite;
  const label = favorite ? "Открепить" : "Закрепить";
  const toggle = () => commands.pin(note.id, !favorite);
  return (
    <>
      <SwipeActions
        colors={colors}
        revision={JSON.stringify([note.id, note.updatedAt, note.title, note.favorite])}
        menu={show}
        onHold={onHold}
        menuID={"actions-" + note.id}
        menuLabel={"Действия · " + (note.title || "Без названия")}
        open={open}
        drag={drag}
        right={{ icon: favorite ? "pin-off" : "pin", quick: true, label, hint: label, run: toggle }}
        left={{
          icon: "trash2",
          label: "Удалить",
          hint: "Удалить",
          danger: true,
          prepare: () => commands.prepareDelete(note.id),
        }}
      >
        {children}
      </SwipeActions>
      {menu && (
        <Sheet colors={colors} title={menu.actions.note.title || "Без названия"} menu={menu} close={close}>
          <Action colors={colors} label="Открыть" icon="file-text" onPress={() => run(open)} />
          <Action
            colors={colors}
            label={label}
            icon={favorite ? "pin-off" : "pin"}
            testID="row-favorite"
            onPress={() => run(toggle)}
          />
          {commands.copy && (
            <Action colors={colors} label="Скопировать ссылку" icon="link2" testID="row-copy-link"
              onPress={() => run(() => commands.copy?.(note.id))} />
          )}
          {!note.dailyDate && commands.move && (
            <Action colors={colors} label="Переместить" icon="folder" testID="row-move"
              onPress={() => run(() => commands.move?.(note.id))} />
          )}
          {!note.dailyDate && (
            <>
              {commands.asTask && !note.task && (
                <Action
                  colors={colors}
                  label="Сделать задачей"
                  icon="circle-check"
                  testID="row-as-task"
                  onPress={() => run(() => commands.asTask?.(note.id))}
                />
              )}
              <Action
                colors={colors}
                label="Дочерняя заметка"
                icon="plus"
                onPress={() => run(() => commands.child(note.id))}
              />
            </>
          )}
          <Action
            colors={colors}
            label="Удалить"
            icon="trash2"
            danger
            testID="row-delete"
            onPress={() => run(menu.actions.requestDelete)}
          />
        </Sheet>
      )}
    </>
  );
}

export function ConfirmNoteDeletion({ note, colors, close, confirm, recording, checklist }: {
  note: NoteSummary;
  colors: AppColors;
  close: () => void;
  confirm: () => boolean;
  recording?: boolean;
  checklist?: boolean;
}) {
  const [changed, setChanged] = useState(false);
  const { title, detail } = noteDeletion(note);
  return (
    <Sheet colors={colors} title={title} close={close} desktopWidth={432}>
      <Text style={{ color: colors.text, fontSize: 17, lineHeight: 24 }} numberOfLines={3}>
        {note.dailyDate ? dayLabel(note.dailyDate) : note.title.trim() || "Без названия"}
      </Text>
      {recording || changed ? (
        <Text accessibilityRole="alert" style={{ color: colors.danger }}>
          {recording ? "Сначала заверши запись встречи." : "Запись изменилась или недоступна. Открой её заново."}
        </Text>
      ) : (
        <Text style={{ color: colors.muted, lineHeight: 20 }}>{checklist
          ? "Задача исчезнет из списка в заметке. Её можно будет вернуть из корзины."
          : detail}</Text>
      )}
      <DialogActions colors={colors} cancel={close} cancelID="cancel-delete-note">
        {!recording && !changed && <Action colors={colors} label="В корзину" icon="trash2" danger testID="confirm-delete-note"
          onPress={() => { if (!confirm()) setChanged(true); }} />}
      </DialogActions>
    </Sheet>
  );
}

export function TrashButton({ colors, repository, settings }: {
  colors: AppColors; repository: NotesRepository; settings?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(30);
  const trash = repository.getSnapshot().trash;
  const close = () => {
    setOpen(false);
    setQuery("");
    setError("");
    setLimit(30);
  };
  const rows = open ? trash.filter((note) => normalize(trashTitle(note)).includes(normalize(query))) : [];
  useWorkspaceView("trash", () => ({ rows: rows.slice(0, Math.min(limit, 120)).map((n) => n.id) }), open);
  return (
    <>
      {settings ? (
        <SettingsRow colors={colors} label="Корзина" icon="trash2" value={String(trash.length)}
          onPress={() => setOpen(true)} testID="trash" />
      ) : <Pressable
        testID="trash"
        accessibilityRole="button"
        accessibilityLabel="Корзина"
        onPress={() => setOpen(true)}
        style={({ pressed }) => [
          controls.row,
          { paddingHorizontal: 6, minHeight: 44, opacity: pressed ? 0.55 : 1 },
        ]}
      >
        <Icon name="trash2" size={18} color={colors.muted} />
        <Text style={{ color: colors.muted, fontSize: 15 }}>Корзина · {trash.length}</Text>
      </Pressable>}
      {open && (
        <Sheet colors={colors} title="Корзина" close={close}>
          {(trash.length > 10 || !!query) && (
            <Field
              colors={colors}
              draft
              value={query}
              onChangeText={setQuery}
              placeholder="Найти в корзине"
              accessibilityLabel="Найти в корзине"
            />
          )}
          {!!error && (
            <Text accessibilityRole="alert" style={{ color: colors.danger }}>
              {error}
            </Text>
          )}
          {!rows.length && (
            <Text style={{ color: colors.muted }}>{query ? "Нет совпадений" : "Корзина пуста"}</Text>
          )}
          {rows.slice(0, limit).map((note) => {
            const day = dailyNoteDate(note);
            const title = day ? dayLabel(day) : trashTitle(note);
            return (
              <View key={note.id} style={[controls.row, { paddingVertical: 6 }]}>
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                  <Text numberOfLines={2} style={{ color: colors.text, fontSize: 16 }}>
                    {title}
                  </Text>
                  <Text style={{ color: colors.muted, fontSize: 12 }}>
                    {dayLabel(localDateKey(new Date(note.content.attrs!.trashedAt)))}
                  </Text>
                </View>
                <Pressable
                  testID={"restore-trash-" + note.id}
                  accessibilityRole="button"
                  accessibilityLabel={"Восстановить " + title}
                  style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 6 }}
                  onPress={() => {
                    if (repository.restoreTrash(note.id)) {
                      haptic();
                      close();
                    } else
                      setError(
                        "Не удалось вернуть запись. Проверь, что исходная заметка доступна и в ней есть место.",
                      );
                  }}
                >
                  <Text style={{ fontSize: 15, fontWeight: "600", color: colors.accent }}>Вернуть</Text>
                </Pressable>
              </View>
            );
          })}
          {rows.length > limit && (
            <Action colors={colors} label="Показать ещё" onPress={() => setLimit((n) => n + 30)} />
          )}
        </Sheet>
      )}
    </>
  );
}
