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
      revision={JSON.stringify([task.key, task.pageId, task.path, task.text, task.date, task.status, task.checked, task.pinned])}
      menu={menu}
      menuButton={menuButton}
      menuID={"actions-task-" + task.key}
      menuLabel={"Свойства задачи · " + task.text}
      right={{
        icon: task.checked ? "undo2" : "check",
        label: task.checked ? "Вернуть в работу" : "Выполнить",
        hint: task.checked ? "Вернуть" : "Готово",
        run: () => update({ checked: !task.checked }),
      }}
      left={{
        icon: "pin",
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
  return (
    <SwipeActions
      {...row}
      revision={JSON.stringify([event.rootId, event.occurrence, event.note.id, event.note.updatedAt, event.title, event.date, event.time])}
      menu={menu}
      menuID={"actions-event-" + event.rootId + "-" + event.occurrence}
      menuLabel={"Параметры встречи · " + event.title}
      right={{ icon: "calendar", label: "Открыть встречу", hint: "Открыть", run: row.open }}
      left={menu ? { icon: "settings2", label: "Параметры встречи", hint: "Параметры", run: menu } : undefined}
    >
      {children}
    </SwipeActions>
  );
}
