import { createContext, useContext, type ReactNode } from "react";
import type { Event } from "./agenda";
import type { Task, TaskPatch } from "./library";
import { SwipeActions, useRowMenu, type RowControl } from "./SwipeActions";
import { Action, Sheet } from "./Controls";
import type { RowDrag } from "./horizontal";
import type { AppColors } from "./theme";

type Row = {
  colors: AppColors;
  disabled?: boolean;
  open: () => void;
};

// Align the 22 pt icon to the text column. Its entire 44 pt target must
// remain inside the clipping view that hides the swipe commands.
export const taskCheckInset = (44 - 22) / 2;

export const PrepareTaskDeletion = createContext<((task: Task) => () => void) | null>(null);

export function TaskActions({
  task, update, edit, menuButton, drag, children, ...row
}: Row & {
  task: Task;
  update: (patch: TaskPatch) => void;
  edit: () => void;
  drag?: RowDrag;
  menuButton?: boolean;
  children: (control: RowControl, canTap: () => boolean) => ReactNode;
}) {
  const { colors, open } = row;
  const prepare = useContext(PrepareTaskDeletion);
  if (!prepare) throw new Error("Missing task deletion provider");
  const request = () => prepare(task);
  const { menu, close, show, run, onHold } = useRowMenu(() => ({ task, requestDelete: request() }));
  const pin = task.pinned ? "Открепить" : "Закрепить";
  const pinIcon = task.pinned ? "pin-off" : "pin";
  const toggle = () => update({ pinned: !task.pinned });
  return (
    <>
      <SwipeActions
        {...row}
        style={!drag && { marginLeft: -taskCheckInset }}
        revision={JSON.stringify([task.key, task.pageId, task.path, task.text, task.date, task.status, task.checked, task.pinned, task.relation])}
        drag={drag}
        menu={show}
        onHold={onHold}
        menuButton={menuButton}
        menuID={"actions-task-" + task.key}
        menuLabel={"Действия · " + task.text}
        left={drag ? undefined : {
          icon: "trash2", label: "Удалить", hint: "Удалить", danger: true, prepare: request,
        }}
        right={drag ? undefined : {
          quick: true, icon: pinIcon, label: pin, hint: pin, run: toggle,
        }}
      >
        {children}
      </SwipeActions>
      {menu && (
        <Sheet colors={colors} title={menu.actions.task.text} menu={menu} close={close}>
          <Action colors={colors} label="Открыть" icon="file-text" onPress={() => run(open)} />
          <Action colors={colors} label={pin} icon={pinIcon} testID="row-favorite" onPress={() => run(toggle)} />
          <Action colors={colors} label="Свойства задачи" icon="settings2" testID="row-task-edit" onPress={() => run(edit)} />
          <Action colors={colors} label="Удалить" icon="trash2" danger testID="row-delete"
            onPress={() => run(menu.actions.requestDelete)} />
        </Sheet>
      )}
    </>
  );
}

export function EventActions({
  event, menu, children, ...row
}: Row & {
  event: Event;
  menu?: () => void;
  children: (control: RowControl) => ReactNode;
}) {
  const details = event.calendar ? undefined : menu;
  return (
    <SwipeActions
      {...row}
      revision={JSON.stringify([event.rootId, event.occurrence, event.note.id, event.note.updatedAt, event.title, event.date, event.time])}
      menu={menu}
      menuID={"actions-event-" + event.rootId + "-" + event.occurrence}
      menuLabel={(event.calendar ? "Сведения о встрече · " : "Параметры встречи · ") + event.title}
      right={{ icon: "calendar", label: "Открыть встречу", hint: "Открыть", run: row.open }}
      left={details ? { icon: "settings2", label: "Параметры встречи", hint: "Параметры", run: details } : undefined}
    >
      {children}
    </SwipeActions>
  );
}
