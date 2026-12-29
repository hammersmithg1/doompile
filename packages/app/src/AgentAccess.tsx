import { useMemo, useState } from "react";
import { Platform, ScrollView, Text, View } from "react-native";
import { Button, Field, Hint, Line, ModePicker, Section, s, usePalette } from "./AgentUI";
import { Icon, Pressable, useDesktop, webA11y } from "./Ui";
import {
  closed,
  deviceActions,
  noteActions,
  requestLabels,
  rights,
  type Actions,
  type AgentProfile,
  type Mode,
  type DeviceAction,
  type NoteAction,
  type Scope,
} from "./agents";
import {
  accessLevel,
  columns,
  currentAccess,
  forWorkspace,
  levelTitle,
  levels,
  permissionHints,
  preset,
  rootRights,
  type Column,
  type Level,
} from "./agent-policy";
import type { SettingsProps } from "./AgentSettings";
import type { NoteSummary } from "./types";
import { canonical } from "./merge";

const headings = { read: "Читать", create: "Создать", edit: "Править" } as const;
const order = Object.keys(headings) as Column[];
const title = (n?: NoteSummary) => (n ? n.title.trim() || "Без названия" : "Недоступная заметка");
const stamp = ({ id, version }: AgentProfile) => ({ id, version });
const none = (a: Actions) => Object.values(a).every((v) => v === "deny");
const shortSummary = (a: Actions) =>
  (Object.keys(noteActions) as NoteAction[])
    .filter((k) => a[k] !== "deny")
    .map((k) => noteActions[k] + (a[k] === "ask" ? " · спросить" : ""))
    .join(", ") || "Нет доступа";

// AppKit currently exposes RN radios and checkboxes as generic groups.
// Keep the action and its state available to keyboard and VoiceOver users.
function choice(role: "radio" | "checkbox", checked: boolean | "mixed", press: () => void) {
  return {
    onPress: press,
    accessibilityRole: Platform.OS === "macos" ? ("button" as const) : role,
    accessibilityState: { checked },
    ...(Platform.OS === "macos" && {
      accessibilityValue: {
        text: checked === "mixed" ? "С подтверждением" : checked ? "Выбрано" : "Не выбрано",
      },
    }),
    ...webA11y({ checked }),
    ...(Platform.OS === "web" && {
      onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
        // React Native Web handles Enter but reserves Space for buttons.
        if (event.key === " " && event.currentTarget.tagName !== "BUTTON") {
          event.preventDefault();
          if (!event.repeat) press();
        } else if (
          role === "radio" &&
          ["ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight"].includes(event.key)
        ) {
          const options = Array.from(
            event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [],
          );
          const index = options.indexOf(event.currentTarget);
          if (index < 0) return;
          event.preventDefault();
          const delta = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
          const target = options[(index + delta + options.length) % options.length];
          target.focus();
          target.click();
        }
      },
    }),
  };
}

function Check({ mode, label, toggle, id }: { mode: Mode; label: string; toggle: () => void; id: string }) {
  const c = usePalette();
  const checked = mode === "allow";
  return (
    <Pressable
      testID={id}
      {...choice("checkbox", mode === "ask" ? "mixed" : checked, toggle)}
      accessibilityLabel={label + (mode === "ask" ? " · с подтверждением" : "")}
      style={({ pressed }) => ({
        width: "19%",
        minHeight: 44,
        alignItems: "center",
        justifyContent: "center",
        opacity: pressed ? 0.65 : 1,
      })}
    >
      <View
        style={{
          width: 21,
          height: 21,
          borderRadius: 6,
          borderWidth: checked ? 0 : 1.3,
          borderColor: mode === "ask" ? c.accent : c.muted,
          backgroundColor: checked ? c.lime : mode === "ask" ? c.limeSoft : "transparent",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {checked ? (
          <Icon name="check" size={16} color={c.onLime} />
        ) : mode === "ask" ? (
          <Text style={{ fontWeight: "600", color: c.accent, fontSize: 13 }}>?</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

type Row = { key: string; label: string; actions: Actions; change: (a: Actions) => void; branch?: Scope };
function Matrix({
  policy: p,
  patch,
  notes,
  blocked,
}: {
  policy: AgentProfile;
  patch: (v: Partial<AgentProfile>) => void;
  notes: NoteSummary[];
  blocked: string[];
}) {
  const c = usePalette();
  const [detail, expand] = useState("");
  const [picker, show] = useState<"add" | "check">();
  const [query, search] = useState("");
  const [limit, more] = useState(24);
  const known = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const tree = new Map(known);
  for (const id of blocked) tree.delete(id);
  const update = (root: string, actions: Actions) => {
    const old = p.rules.find((r) => r.root === root);
    const rules = p.rules.filter((r) => r !== old);
    if (root !== "*" || !none(actions)) rules.push({ root, tree: old?.tree ?? true, actions });
    patch({ rules });
  };
  const path = (n: NoteSummary) => {
    const names = [title(n)];
    let parent = n.parentId ?? n.taskSourceId;
    for (let i = 0; i < 5 && parent; i++) {
      const row = known.get(parent);
      if (!row) break;
      names.unshift(title(row));
      parent = row.parentId ?? row.taskSourceId;
    }
    return names.join(" / ");
  };
  const choices = picker
    ? notes.filter(
        (n) =>
          (picker === "check" || (!p.rules.some((r) => r.root === n.id) && !n.dailyDate)) &&
          (!query || path(n).toLowerCase().includes(query.toLowerCase())),
      )
    : [];
  const rows: Row[] = [
    { key: "notes", label: "Все заметки", actions: rootRights(p), change: (a) => update("*", a) },
  ];
  const w = p.workspace;
  if (w) {
    rows.push(
      {
        key: "daily",
        label: "Daily Inbox",
        actions: w.daily,
        change: (a) => patch({ workspace: { ...w, daily: a }, daily: !none(a) }),
      },
      {
        key: "files",
        label: "Файлы",
        actions: columns(w.files.read, w.files.create, w.files.edit),
        change: (a) =>
          patch({
            workspace: {
              ...w,
              files: { read: a.read === "allow", create: a.create === "allow", edit: a.edit === "allow" },
            },
          }),
      },
    );
  }
  for (const b of p.rules.filter((r) => r.root !== "*"))
    rows.push({
      key: b.root,
      label: title(known.get(b.root)),
      actions: b.actions,
      branch: b,
      change: (a) => patch({ rules: p.rules.map((r) => (r === b ? { ...b, actions: a } : r)) }),
    });
  function toggle(r: Row, k: Column) {
    const a = r.actions;
    const on = a[k] === "deny";
    if (k === "read" && !on) return r.change({ ...closed, ...(!r.branch && w && { create: a.create }) });
    if (k === "edit")
      return r.change({
        ...a,
        ...(on && { read: "allow" }),
        edit: on ? "allow" : "deny",
        own: on ? "allow" : "deny",
        suggest: on ? "allow" : "deny",
      });
    r.change({
      ...a,
      [k]: on ? "allow" : "deny",
      ...((r.branch || !w) && k === "create" && on && a.read === "deny" && { read: "allow" }),
    });
  }
  return (
    <View style={{ gap: 10 }}>
      <Section>
        <View style={[s.inline, { gap: 0, paddingVertical: 10, backgroundColor: c.tool }]}>
          <View style={{ flex: 1, paddingLeft: 11 }}>
            <Text style={{ color: c.muted, fontSize: 12 }}>Раздел</Text>
          </View>
          {order.map((k) => (
            <Text
              key={k}
              adjustsFontSizeToFit
              numberOfLines={1}
              style={{ width: "19%", color: c.muted, fontSize: 11.5, textAlign: "center" }}
            >
              {headings[k]}
            </Text>
          ))}
        </View>
        {rows.map((r) => {
          const opened = detail === r.key;
          const b = r.branch;
          return (
            <View key={r.key} style={{ borderTopWidth: 1, borderColor: c.line }}>
              <View style={[s.inline, { gap: 0 }]}>
                <Pressable
                  onPress={() => expand(opened ? "" : r.key)}
                  testID={"agent-row-" + r.key}
                  accessibilityLabel={r.label + " · дополнительные действия"}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: opened }}
                  {...webA11y({ expanded: opened })}
                  style={({ pressed }) => [
                    s.inline,
                    {
                      gap: 3,
                      flex: 1,
                      minHeight: 47,
                      paddingLeft: 10,
                      paddingVertical: 7,
                      opacity: pressed ? 0.6 : 1,
                    },
                  ]}
                >
                  <Text
                    numberOfLines={2}
                    style={{
                      flexShrink: 1,
                      fontSize: 13.5,
                      lineHeight: 17,
                      color: c.text,
                      fontWeight: "500",
                    }}
                  >
                    {r.label}
                  </Text>
                  <View style={{ transform: [{ rotate: opened ? "90deg" : "0deg" }] }}>
                    <Icon name="chevron-right" size={12} color={c.muted} />
                  </View>
                </Pressable>
                {order.map((k) => (
                  <Check
                    key={k}
                    id={"agent-right-" + r.key + "-" + k}
                    label={r.label + " · " + headings[k]}
                    mode={r.actions[k]}
                    toggle={() => toggle(r, k)}
                  />
                ))}
              </View>
              {opened && (
                <View style={{ backgroundColor: c.background, paddingBottom: 8 }}>
                  {!!b && (
                    <>
                      <Line
                        label="Включить вложенные заметки"
                        selected={b.tree}
                        press={() =>
                          patch({
                            rules: p.rules.map((item) => (item === b ? { ...item, tree: !b.tree } : item)),
                          })
                        }
                      />
                      <Line
                        label="Убрать правило"
                        icon="x"
                        detail="Снова действуют права родительской папки"
                        press={() => {
                          expand("");
                          patch({ rules: p.rules.filter((r) => r !== b) });
                        }}
                      />
                    </>
                  )}
                  {r.key === "files" ? (
                    <View style={s.inset}>
                      <Hint>
                        Можно создавать папки. Правка разрешает переименование, перемещение и отправку в
                        корзину после твоего подтверждения.
                      </Hint>
                    </View>
                  ) : (
                    (Object.keys(noteActions) as NoteAction[])
                      .filter(
                        (k) => r.actions.read !== "deny" || k === "read" || (k === "create" && !!w && !b),
                      )
                      .map((k) => (
                        <ModePicker
                          label={noteActions[k]}
                          key={k}
                          value={r.actions[k]}
                          onChange={(mode) =>
                            r.change(
                              k === "read" && mode === "deny"
                                ? { ...closed, ...(w && !b && { create: r.actions.create }) }
                                : { ...r.actions, [k]: mode },
                            )
                          }
                        />
                      ))
                  )}
                </View>
              )}
            </View>
          );
        })}
      </Section>
      {!w && (
        <Line label="Включить Daily Inbox" selected={p.daily} press={() => patch({ daily: !p.daily })} last />
      )}
      <Hint>
        Нажми на название раздела для точной настройки. Знак «?» означает подтверждение перед действием.
      </Hint>
      <View style={s.wrap}>
        <Button
          icon="plus"
          label="Папка"
          testID="agent-add-branch"
          press={() => {
            show(picker === "add" ? undefined : "add");
            search("");
          }}
        />
        <Button
          icon="lock-keyhole"
          label="Проверить права"
          testID="agent-preview-rights"
          press={() => {
            show(picker === "check" ? undefined : "check");
            search("");
          }}
        />
      </View>
      {picker && (
        <>
          <Hint>
            {picker === "add"
              ? "Для доступа к одной папке оставь «Все заметки» пустым. Новая строка даёт чтение папки и её содержимого."
              : "Итоговые права с учётом родительских папок"}
          </Hint>
          <Field
            label="Поиск по заметкам"
            placeholder="Найти заметку или папку"
            testID="agent-branch-query"
            value={query}
            onChangeText={(value) => {
              search(value);
              more(24);
            }}
          />
          <Section>
            {choices.slice(0, limit).map((n) => (
              <Line
                key={n.id}
                icon="folder"
                label={title(n)}
                testID={"agent-branch-" + n.id}
                detail={
                  picker === "check" ? shortSummary(rights(p, tree, n.id)) : n.parentId ? path(n) : undefined
                }
                press={
                  picker === "add"
                    ? () => {
                        update(n.id, columns(true, false, false));
                        show(undefined);
                        search("");
                      }
                    : undefined
                }
              />
            ))}
            {!choices.length && (
              <View style={s.inset}>
                <Hint>Нет подходящих заметок</Hint>
              </View>
            )}
            {choices.length > limit && <Line label="Показать ещё" press={() => more(limit + 24)} />}
            <Line label="Готово" last press={() => show(undefined)} />
          </Section>
        </>
      )}
    </View>
  );
}

function AppAccess({
  profile: p,
  patch,
  initial,
}: {
  initial?: boolean;
  profile: AgentProfile;
  patch: (v: Partial<AgentProfile>) => void;
}) {
  const w = p.workspace!;
  const allowed = Object.values(w.app).filter((m) => m !== "deny").length;
  const [expanded, toggle] = useState(!!initial);
  return (
    <Section>
      <Line
        testID="agent-app-rights"
        icon="monitor"
        label="Управление приложением"
        detail={allowed ? "Разрешено команд · " + allowed : "Вкладки, тема и сочетания клавиш"}
        last={!expanded}
        press={() => toggle(!expanded)}
      />
      {expanded && (
        <>
          <View style={s.inset}>
            <Hint>
              Команды выполняются только там, откуда ты пишешь. Если пишешь с iPhone, тема и вкладки изменятся
              на iPhone.
            </Hint>
          </View>
          {(Object.keys(deviceActions) as DeviceAction[]).map((k) => (
            <ModePicker
              key={k}
              value={w.app[k]}
              label={deviceActions[k]}
              onChange={(mode) => patch({ workspace: { ...w, app: { ...w.app, [k]: mode } } })}
            />
          ))}
        </>
      )}
    </Section>
  );
}

export function AccessEditor(props: SettingsProps) {
  const { agents, data, notes, state, run, busy, refresh, back } = props;
  const c = usePalette(),
    desktop = useDesktop();
  const request = state.page === "access" ? state.request : undefined;
  const setup = state.page === "access" ? state.setup : undefined;
  const external = state.page === "profile" && state.profile.channel === "mcp";
  const runtime = (state.page === "access" ? state.runtime : undefined) ?? setup ?? agents.subscription?.id;
  const previous = data.profiles.filter((p) => p.channel === "agent");
  const requestedId = state.page === "access" ? state.profileId : undefined;
  const source = external
    ? state.profile
    : request
      ? previous.find((p) => p.id === requestedId)
      : currentAccess(previous, data.usedProfiles, runtime);
  const [base] = useState(() => previous.map(stamp));
  const [profile, set] = useState<AgentProfile>(() => (external ? source! : forWorkspace(source)));
  const [level, choose] = useState<Level | undefined>(() =>
    external || request ? "custom" : accessLevel(source),
  );
  const [presets, showPresets] = useState(!request);
  const [review, confirm] = useState(false);
  const [legacy, showLegacy] = useState(false);
  const [removing, remove] = useState("");
  const [services, showServices] = useState(request?.scope === "service");
  const [expanded, expand] = useState<string>();
  const patch = (patch: Partial<AgentProfile>) => {
    set((p) => ({ ...p, ...patch }));
    confirm(false);
  };
  const others = previous.filter((p) => p.id !== profile.id);
  const chooseLevel = (key: Level) => {
    choose(key);
    if (key !== "custom") set((p) => preset(key, p));
    else if (source && !external && replacesBranches) set(forWorkspace(source));
    confirm(false);
  };
  const extras = !external && others.length > 0;
  const active = data.threads.some(
    (t) =>
      t.channel === "agent" &&
      t.id !== request?.thread &&
      ["queued", "running", "waiting", "device"].includes(t.status),
  );
  const reconnect = data.connections.some((link) =>
    external ? link.profile === profile.id : previous.some((p) => link.profile === p.id),
  );
  const changed = external
    ? !source?.id || canonical(profile) !== canonical(source)
    : !source?.workspace || canonical(profile) !== canonical(source);
  const replacesBranches = !!source?.rules.some(
    (b) => b.root !== "*" && !profile.rules.some((r) => r.root === b.root),
  );
  const migrates =
    !!source && !external && !source.workspace && (!!source.runtime || !!source.expires || !!source.once);
  const askBefore = extras || active || reconnect || replacesBranches || migrates;
  const locked =
    !!busy || (!!request && !changed) || (external && !profile.name.trim()) || (!external && !level);
  const discard = (p: AgentProfile) =>
    run(async () => {
      await agents.send("deleteAccess", stamp(p));
      await refresh();
      agents.wake();
      back();
    });
  const save = (value = profile) => {
    if (!changed && !request && !extras && !external) {
      if (setup) props.start(setup);
      else back();
      return;
    }
    if (!review && askBefore) {
      confirm(true);
      return;
    }
    run(async () => {
      const saved = await agents.send<AgentProfile>(
        external ? "profile" : "access",
        external ? value : { policy: value, previous: base, resume: request?.id },
      );
      await refresh();
      agents.wake();
      if (setup) props.start(setup);
      else props.saved(saved);
    });
  };
  return (
    <>
      <ScrollView style={s.fill} keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
        {request?.scope ? (
          <Section>
            <View style={s.inset}>
              <Text style={{ color: c.text, fontWeight: "600", fontSize: 15 }}>
                {requestLabels[request.scope]}
              </Text>
              <Hint>{request.text}</Hint>
              <Hint>{permissionHints[request.scope]}</Hint>
              <Button
                quiet
                testID="agent-presets"
                label={presets ? "Скрыть уровни доступа" : "Выбрать готовый уровень"}
                press={() => {
                  showPresets(!presets);
                  if (presets) choose("custom");
                }}
              />
            </View>
          </Section>
        ) : external ? (
          <Field
            label="Название подключения"
            placeholder="Название подключения"
            testID="agent-profile-name"
            value={profile.name}
            maxLength={64}
            onChangeText={(name) => patch({ name })}
          />
        ) : (
          <Hint>
            {setup
              ? "Провайдер подключён. Выбери, что " + agents.identity.name + " сможет делать в Doompile."
              : "Эти права действуют во всех чатах " +
                agents.identity.name +
                " и для всех его подписок. Сервисы подключаются отдельно."}
          </Hint>
        )}
        {!external && presets && (
          <Section>
            {(Object.keys(levels) as Level[]).map((key, i) => {
              const item = levels[key],
                selected = level === key;
              return (
                <Pressable
                  key={key}
                  testID={"agent-level-" + key}
                  {...choice("radio", selected, () => chooseLevel(key))}
                  accessibilityLabel={item.title}
                  style={({ pressed }) => [
                    s.line,
                    {
                      gap: 10,
                      paddingVertical: desktop ? 11 : 13,
                      borderTopWidth: i ? 1 : 0,
                      borderColor: c.line,
                      backgroundColor: selected ? c.limeSoft : pressed ? c.tool : "transparent",
                    },
                  ]}
                >
                  <View
                    style={{
                      width: 19,
                      height: 19,
                      borderRadius: 10,
                      borderWidth: selected ? 5.5 : 1.4,
                      borderColor: selected ? c.accent : c.muted,
                    }}
                  />
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={{ fontWeight: "600", color: c.text, fontSize: desktop ? 14.5 : 16 }}>
                      {item.title}
                    </Text>
                    <Text style={{ color: c.muted, fontSize: 13, lineHeight: 17 }}>{item.detail}</Text>
                  </View>
                </Pressable>
              );
            })}
          </Section>
        )}
        {external && (
          <Line
            label="Разрешить подключение"
            selected={profile.enabled}
            press={() => patch({ enabled: !profile.enabled })}
            last
          />
        )}
        {level === "custom" && request?.scope === "app" && (
          <AppAccess profile={profile} patch={patch} initial />
        )}
        {level === "custom" && request?.scope !== "service" && (
          <>
            <Matrix
              policy={profile}
              patch={patch}
              notes={notes}
              blocked={data.exposures.filter((e) => e.profile === profile.id).map((e) => e.note)}
            />
            {!external && request?.scope !== "app" && <AppAccess profile={profile} patch={patch} />}
          </>
        )}
        {!external &&
          data.runtimes.some(
            (a) => a.services.length || profile.services.some((s) => s.runtime === a.id),
          ) && (
            <Section>
              <Line
                icon="globe2"
                label="Внешние сервисы"
                detail={
                  profile.services.length
                    ? "Разрешено · " + profile.services.length
                    : "Отключены даже при полном доступе"
                }
                testID="agent-services"
                last={!services}
                press={() => showServices(!services)}
              />
              {services &&
                data.runtimes
                  .filter((a) => a.services.length || profile.services.some((s) => s.runtime === a.id))
                  .map((a) => {
                    const enabled = profile.services.filter((s) => s.runtime === a.id);
                    const available = [
                      ...a.services,
                      ...enabled
                        .filter((g) => !a.services.some((s) => s.id === g.name))
                        .map((g) => ({ id: g.name, name: g.name + " · недоступен" })),
                    ];
                    return (
                      <View key={a.id}>
                        <Line
                          label={a.name}
                          detail={enabled.length + " из " + available.length}
                          selected={expanded === a.id}
                          press={() => expand(expanded === a.id ? undefined : a.id)}
                        />
                        {expanded === a.id &&
                          available.map((service) => (
                            <ModePicker
                              key={service.id}
                              label={service.name}
                              value={enabled.find((g) => g.name === service.id)?.mode ?? "deny"}
                              onChange={(mode) =>
                                patch({
                                  services: [
                                    ...profile.services.filter(
                                      (g) => g.name !== service.id || g.runtime !== a.id,
                                    ),
                                    ...(mode === "deny" ? [] : [{ name: service.id, mode, runtime: a.id }]),
                                  ],
                                })
                              }
                            />
                          ))}
                      </View>
                    );
                  })}
            </Section>
          )}
        {extras && (
          <Section>
            <Line
              icon="history"
              label="Предыдущие настройки"
              testID="agent-legacy"
              detail={"Лишних записей · " + others.length + ". Разрешения не складываются."}
              press={() => showLegacy(!legacy)}
              last={!legacy}
            />
            {legacy &&
              others.map((p) => (
                <View key={p.id} style={s.inset}>
                  <Line
                    label={p.name}
                    detail={[
                      p.enabled ? levelTitle(p) : "Отключено",
                      data.runtimes.find((a) => a.id === p.runtime)?.name,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    last
                  />
                  {p.enabled && !p.once && !p.expires && !request && (
                    <Button
                      label="Использовать эти права"
                      press={() => {
                        set(forWorkspace(p));
                        choose(accessLevel(p) ?? "custom");
                        confirm(false);
                        remove("");
                      }}
                    />
                  )}
                  {removing === p.id && (
                    <Hint alert>Задачи с этими правами остановятся. История чатов останется.</Hint>
                  )}
                  <Button
                    danger
                    testID={"agent-delete-" + p.id}
                    label={removing === p.id ? "Подтвердить удаление" : "Удалить"}
                    press={() => (removing === p.id ? discard(p) : remove(p.id))}
                  />
                </View>
              ))}
          </Section>
        )}
      </ScrollView>
      <View
        style={{
          gap: 8,
          borderTopWidth: 1,
          borderColor: c.line,
          paddingHorizontal: desktop ? 16 : 18,
          paddingVertical: desktop ? 12 : 14,
        }}
      >
        {review && (
          <View style={{ gap: 6 }}>
            {replacesBranches && (
              <Hint alert>
                Изменятся ограничения отдельных папок. Чтобы сохранить исключения, вернись к прежним
                настройкам.
              </Hint>
            )}
            {migrates && (
              <Hint alert>Новые права будут действовать для всех подписок без ограничения по времени.</Hint>
            )}
            {extras && (
              <Hint alert>
                Сохранятся выбранные права и инструкции. Остальные старые записи доступа будут удалены.
                Переписка останется.
              </Hint>
            )}
            {active && <Hint alert>Остальные задачи с прежними правами остановятся.</Hint>}
            {reconnect && <Hint alert>Внешним клиентам с этими правами потребуется повторный вход.</Hint>}
          </View>
        )}
        <Button
          primary
          testID="agent-save"
          label={
            review
              ? "Подтвердить изменения"
              : request
                ? "Сохранить и продолжить"
                : setup
                  ? "Перейти в чат"
                  : "Сохранить доступ"
          }
          disabled={locked}
          press={() => save()}
        />
        {setup && !source && !extras && !level && (
          <Button quiet label="Пока только чат" testID="agent-skip" press={() => save(forWorkspace())} />
        )}
        {external && profile.id && (
          <>
            {removing === profile.id && (
              <Hint alert>Подключённые клиенты потеряют этот доступ. Переписка останется.</Hint>
            )}
            <Button
              danger
              quiet
              testID="agent-delete-client"
              label={removing === profile.id ? "Подтвердить удаление" : "Удалить доступ"}
              press={() => (removing === profile.id ? discard(profile) : remove(profile.id))}
            />
          </>
        )}
      </View>
    </>
  );
}
