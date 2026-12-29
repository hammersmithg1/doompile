import { useMemo, useState } from "react";
import { View } from "react-native";
import {
  accessPresets,
  deviceActions,
  modes,
  noteActions,
  rights,
  type Actions,
  type AgentDevice,
  type AgentProfile,
  type AgentRuntime,
  type DeviceAction,
  type DeviceGrant,
  type Mode,
  type NoteAction,
  type Scope,
} from "./agents";
import { Button, Field, Hint, Line, ModePicker, Section, s } from "./AgentUI";
import type { NoteSummary } from "./types";
import { canonical } from "./merge";

const presets = Object.values(accessPresets);
const actionKeys = Object.keys(noteActions) as NoteAction[];
const presetName = (value: Actions) =>
  presets.find((p) => canonical(p.actions) === canonical(value))?.label ?? "Вручную";
const title = (note?: NoteSummary) => (note ? note.title || "Без названия" : "Заметка недоступна");
type EditProps = { profile: AgentProfile; change: (patch: Partial<AgentProfile>) => void };
function Rule({
  value,
  label,
  change,
  remove,
}: {
  value: Scope;
  label: string;
  change: (r: Scope) => void;
  remove: () => void;
}) {
  const [expanded, expand] = useState(false);
  const [details, showDetails] = useState(false);
  const update = (key: NoteAction, mode: Mode) => {
    const actions =
      key === "read" && mode === "deny" ? accessPresets.exclude.actions : { ...value.actions, [key]: mode };
    change({ ...value, actions });
  };
  return (
    <Section>
      <Line
        label={label}
        detail={
          presetName(value.actions) +
          (value.root === "*" ? "" : value.tree ? " · с подзаметками" : " · только эта страница")
        }
        selected={expanded}
        icon={value.actions.read === "deny" ? "lock-keyhole" : "folder"}
        press={() => expand(!expanded)}
        last={!expanded}
      />
      {expanded && (
        <>
          <View style={s.inset}>
            {value.root !== "*" && (
              <View style={s.wrap}>
                <Button label="Только эта" selected={!value.tree} press={() => change({ ...value, tree: false })} />
                <Button
                  label="С подзаметками"
                  selected={value.tree}
                  press={() => change({ ...value, tree: true })}
                />
              </View>
            )}
            <View style={s.wrap}>
              {presets.map((p) => (
                <Button
                  key={p.label}
                  label={p.label}
                  selected={presetName(value.actions) === p.label}
                  press={() => change({ ...value, actions: p.actions })}
                />
              ))}
            </View>
            <Hint>
              {value.actions.read === "deny"
                ? "Закрытая ветка имеет приоритет над разрешениями внутри неё."
                : "«Вести свои» позволяет создавать материалы и менять только созданные с этим доступом заметки."}
            </Hint>
            <View style={s.wrap}>
              <Button
                icon="settings2"
                label={details ? "Свернуть" : "По действиям"}
                press={() => showDetails(!details)}
              />
              <Button quiet danger label="Убрать правило" press={remove} />
            </View>
          </View>
          {details &&
            actionKeys
              .filter((k) => k === "read" || value.actions.read !== "deny")
              .map((k) => (
                <ModePicker
                  key={k}
                  label={noteActions[k]}
                  value={value.actions[k]}
                  onChange={(m) => update(k, m)}
                />
              ))}
        </>
      )}
    </Section>
  );
}
export function BranchAccess({
  profile,
  change,
  notes,
  blocked,
}: { notes: NoteSummary[]; blocked: string[] } & EditProps) {
  const [picking, setPicking] = useState(false);
  const [query, search] = useState("");
  const [preview, setPreview] = useState(false);
  const [more, setMore] = useState(40);
  const map = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const allowed = useMemo(() => {
    const tree = new Map(map);
    for (const id of blocked) tree.delete(id);
    return tree;
  }, [map, blocked]);
  const path = (n: NoteSummary) => {
    const names = [title(n)];
    let parent = n.parentId ?? n.taskSourceId;
    for (let i = 0; i < 6 && parent; i++) {
      const row = map.get(parent);
      if (!row) break;
      names.unshift(title(row));
      parent = row.parentId ?? row.taskSourceId;
    }
    return names.join(" / ");
  };
  const add = (root: string) => {
    change({ rules: [...profile.rules, { root, tree: true, actions: accessPresets.read.actions }] });
    setPicking(false);
    search("");
    setMore(40);
  };
  const choices =
    picking || preview
      ? notes.filter(
          (n) =>
            (preview || !profile.rules.some((r) => r.root === n.id)) &&
            (!query || path(n).toLowerCase().includes(query.toLowerCase())),
        )
      : [];
  return (
    <Section title="Библиотека" plain>
      {!profile.rules.length && (
        <Hint>
          {profile.channel === "mcp"
            ? "Выбери хотя бы одну ветку. Пока все заметки закрыты."
            : "Библиотека закрыта. Можно передать выделение в отдельном поручении. Правка выделения попросит подтверждение."}
        </Hint>
      )}
      {profile.rules.map((r) => (
        <Rule
          key={r.root}
          value={r}
          label={r.root === "*" ? "Вся библиотека" : title(map.get(r.root))}
          change={(v) => change({ rules: profile.rules.map((other) => (other === r ? v : other)) })}
          remove={() => change({ rules: profile.rules.filter((other) => other !== r) })}
        />
      ))}
      <View style={s.wrap}>
        <Button
          label={picking ? "Готово" : "Добавить ветку"}
          icon={picking ? "check" : "plus"}
          testID="agent-add-branch"
          press={() => {
            setPicking(!picking);
            setPreview(false);
            search("");
            setMore(40);
          }}
        />
        <Button
          label={preview ? "Закрыть проверку" : "Проверить права"}
          icon="lock-keyhole"
          press={() => {
            setPreview(!preview);
            setPicking(false);
            search("");
            setMore(40);
          }}
        />
      </View>
      {(preview || picking) && (
        <>
          <Field
            label="Название ветки"
            testID="agent-branch-query"
            placeholder="Найти заметку"
            value={query}
            onChangeText={search}
          />
          <Section title={preview ? "Какие права получит агент" : "Добавить правило"}>
            {picking && !profile.rules.some((r) => r.root === "*") && !query && (
              <Line
                label="Вся библиотека"
                detail="Включая новые корневые заметки"
                press={() => add("*")}
                icon="layers"
                testID="agent-whole-library"
              />
            )}
            {choices.slice(0, more).map((n) => {
              if (!preview)
                return (
                  <Line
                    key={n.id}
                    icon="folder"
                    label={title(n)}
                    detail={n.parentId || n.taskSourceId ? path(n) : undefined}
                    press={() => add(n.id)}
                  />
                );
              const actions = rights(profile, allowed, n.id);
              const detail = actionKeys
                .filter((k) => actions[k] !== "deny")
                .map((k) => noteActions[k] + (actions[k] === "ask" ? " · спросить" : ""))
                .join(", ");
              return (
                <Line
                  key={n.id}
                  label={title(n)}
                  detail={detail || "Нет доступа"}
                  icon={detail ? "folder" : "lock-keyhole"}
                />
              );
            })}
            {!choices.length && !!query && <Line label="Ничего не найдено" last />}
            {choices.length > more && <Button quiet label="Показать ещё" press={() => setMore(more + 40)} />}
          </Section>
        </>
      )}
      {!!profile.rules.length && (
        <Line
          label="Включить Daily Inbox"
          icon="calendar"
          detail="Действует в пределах выбранных правил"
          selected={profile.daily}
          press={() => change({ daily: !profile.daily })}
          last
        />
      )}
    </Section>
  );
}
const noDevice: DeviceGrant["actions"] = {
  open: "deny",
  theme: "deny",
  sync: "deny",
  shortcut: "deny",
  update: "deny",
};
export function DeviceAccess({
  profile,
  change,
  devices,
  local,
}: EditProps & { devices: AgentDevice[]; local: string }) {
  const [editing, set] = useState("");
  return (
    <Section plain title="Устройства">
      {!devices.length && <Hint>Открой Doompile на нужном устройстве.</Hint>}
      {devices.map((d) => {
        const actions = profile.devices.find((g) => g.device === d.id)?.actions ?? noDevice;
        const update = (values: DeviceGrant["actions"]) => {
          const next = profile.devices.filter((g) => g.device !== d.id);
          if (Object.values(values).some((v) => v !== "deny")) next.push({ device: d.id, actions: values });
          change({ devices: next });
        };
        return (
          <Section key={d.id}>
            <Line
              label={d.name + (local === d.id ? " · это устройство" : "")}
              icon={d.name.startsWith("iPhone") ? "smartphone" : "monitor"}
              detail={
                d.actions
                  .filter((k) => actions[k] !== "deny")
                  .map((k) => deviceActions[k])
                  .join(", ") || "Нет доступа"
              }
              press={() => set(editing === d.id ? "" : d.id)}
              last={editing !== d.id}
            />
            {editing === d.id && (
              <>
                <View style={s.inset}>
                  <View style={s.wrap}>
                    <Button
                      label="Все с вопросом"
                      press={() => update({ ...noDevice, ...Object.fromEntries(d.actions.map((k) => [k, "ask"])) })}
                    />
                    <Button quiet danger label="Закрыть" press={() => update(noDevice)} />
                  </View>
                  <Hint>Выполняется в открытом приложении. Установку обновлений подтверждает система.</Hint>
                </View>
                {d.actions.map((k) => (
                  <ModePicker
                    key={k}
                    label={deviceActions[k]}
                    value={actions[k]}
                    onChange={(v) => update({ ...actions, [k]: v })}
                  />
                ))}
              </>
            )}
          </Section>
        );
      })}
    </Section>
  );
}
export function ServiceAccess({ profile, change, account }: EditProps & { account?: AgentRuntime }) {
  const [filter, set] = useState("");
  const [editing, edit] = useState("");
  const services = account?.services ?? [];
  const visible = services.filter((service) => service.name.toLowerCase().includes(filter.toLowerCase()));
  const unavailable = profile.services.filter((g) => !services.some((s) => s.id === g.name));
  const select = (name: string, mode: Mode) => {
    const next = profile.services.filter((g) => g.name !== name);
    if (mode !== "deny") next.push({ name, mode });
    change({ services: next });
  };
  return (
    <Section title="Внешние сервисы" plain>
      <Hint>
        {!account
          ? "Выбери подписку Codex, чтобы настроить её сервисы."
          : account.scanning
            ? "Загружаю список инструментов…"
            : !services.length
              ? "Codex не сообщил о доступных сервисах. Проверь подключение."
              : "«Спросить» показывает команду и данные до отправки. «Авто» разрешает все доступные действия сервиса, включая отправку и удаление."}
      </Hint>
      {!!unavailable.length && (
        <Button
          label="Убрать недоступные сервисы"
          danger
          press={() => change({ services: profile.services.filter((g) => !unavailable.includes(g)) })}
        />
      )}
      {services.length > 5 && (
        <Field label="Поиск сервиса" placeholder="Найти сервис" value={filter} onChangeText={set} />
      )}
      {!!visible.length && (
        <Section>
          {visible.map((service) => {
            const grant = profile.services.find((g) => g.name === service.id)?.mode ?? "deny";
            return (
              <View key={service.id}>
                <Line
                  label={service.name}
                  icon="globe2"
                  detail={modes[grant] + " · команд " + service.tools}
                  press={() => edit(editing === service.id ? "" : service.id)}
                />
                {editing === service.id && (
                  <ModePicker label={service.name} value={grant} onChange={(m) => select(service.id, m)} />
                )}
              </View>
            );
          })}
        </Section>
      )}
    </Section>
  );
}
