import type { ReactNode } from "react";
import type { Event } from "./agenda";
import type { Task, TaskPatch } from "./library";
import { SwipeActions, type RowControl } from "./SwipeActions";
import type { AppColors } from "./theme";

type Row = {
  colors: AppColors;
  disabled?: boolean;
  open: () => void;
};

// Align the 22 pt icon to the text column. Its entire 44 pt target must
// remain inside the clipping view that hides the swipe commands.
export const taskCheckInset = (44 - 22) / 2;

export function TaskActions({
  task, update, menu, menuButton, children, ...row
}: Row & {
  task: Task;
  update: (patch: TaskPatch) => void;
  menu: () => void;
  menuButton?: boolean;
  children: (control: RowControl, canTap: () => boolean) => ReactNode;
}) {
  const pin = task.pinned ? "Открепить" : "Закрепить";
  return (
    <SwipeActions
      {...row}
      style={{ marginLeft: -taskCheckInset }}
      revision={JSON.stringify([task.key, task.pageId, task.path, task.text, task.date, task.status, task.checked, task.pinned])}
      menu={menu}
      menuButton={menuButton}
      menuID={"actions-task-" + task.key}
      menuLabel={"Свойства задачи · " + task.text}
      left={{
        quick: true,
        icon: task.checked ? "undo2" : "check",
        label: task.checked ? "Вернуть в работу" : "Выполнить",
        hint: task.checked ? "Вернуть" : "Готово",
        run: () => update({ checked: !task.checked }),
      }}
      right={{
        quick: true,
        icon: task.pinned ? "pin-off" : "pin",
        label: pin,
        hint: pin,
        run: () => update({ pinned: !task.pinned }),
      }}
    >
      {children}
    </SwipeActions>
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
