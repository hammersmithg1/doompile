import { useState } from "react";
import { Linking, NativeModules, Platform, Text, View } from "react-native";
import { BranchAccess, DeviceAccess, ServiceAccess } from "./AgentAccess";
import { Button, Field, Hint, Line, Section, s, usePalette } from "./AgentUI";
import {
  emptyProfile,
  type AgentLogin,
  type AgentProfile,
  type AgentRuntime,
  type AgentSnapshot,
  type InstructionVersion,
} from "./agents";
import type { AgentControls } from "./agent-client";
import type { NoteSummary } from "./types";
import { commandKey, Pressable } from "./Ui";
import { AgentAvatar, Quota } from "./AgentIdentity";
import { choosePhoto } from "./PhotoViews";
import { providerNames, type Provider } from "./agents";

export type Manage =
  | { page: "settings" }
  | { page: "connect" }
  | { page: "global" }
  | { page: "mcp" }
  | { page: "identity" }
  | { page: "access" }
  | { page: "profile"; profile: AgentProfile };
export type SettingsProps = {
  agents: AgentControls;
  data: AgentSnapshot;
  notes: NoteSummary[];
  state: Manage;
  open: (next: Manage) => void;
  run: (work: () => Promise<void>) => void;
  refresh: () => Promise<void>;
  busy: boolean;
  login?: AgentLogin;
  setLogin: (login?: AgentLogin) => void;
  resume: boolean;
  back: () => void;
  saved: (profile: AgentProfile) => void;
  start: (runtime?: string, preview?: boolean) => void;
};
export const profileKinds = {
  agent: "Права и инструкции",
  support: "Для обращений",
  mcp: "Доступ к заметкам",
};

export function newAssistant(runtime?: string | null) {
  return { ...emptyProfile("agent"), runtime: runtime || null };
}
export function accessSummary(p?: AgentProfile) {
  const limits = [
    p?.rules.some((r) => r.actions.read !== "deny") && "Заметки",
    p?.services.some((s) => s.mode !== "deny") && "Сервисы",
    p?.devices.some((d) => Object.values(d.actions).some((a) => a !== "deny")) && "Устройства",
  ].filter(Boolean);
  return limits.length ? limits.join(" · ") : "Только сообщения и вложения";
}
export const connectionState = (r: AgentRuntime) =>
  r.status === "ready"
    ? r.scanning
      ? "Ищу сервисы…"
      : r.limited
        ? "Подключён · сервисы недоступны"
        : r.services.length
          ? "Сервисов · " + r.services.length
          : "Подключён"
    : r.status === "login"
      ? "Ждёт входа"
      : "Нет связи";
function Copy({ text, label }: { text: string; label: string }) {
  const [copied, set] = useState(false);
  const [error, failed] = useState(false);
  const copy = async () => {
    try {
      if (Platform.OS === "web") await navigator.clipboard.writeText(text);
      else await NativeModules.DPInbox.copyNoteLink(text);
      set(true);
      failed(false);
    } catch {
      failed(true);
    }
  };
  return (
    <Button
      label={error ? "Выдели и скопируй вручную" : copied ? "Скопировано" : label}
      icon={copied ? "check" : "link2"}
      press={() => void copy()}
    />
  );
}
function StartButton({
  start,
  resume,
  busy,
  runtime,
}: Pick<SettingsProps, "start" | "busy" | "resume"> & { runtime?: string }) {
  return (
    <Button
      primary
      icon="square-pen"
      label={resume ? "Вернуться в чат" : "Написать сообщение"}
      testID="agent-start"
      disabled={busy}
      press={() => start(runtime)}
    />
  );
}
function IdentityEditor({ agents, run, refresh, busy, back, data }: SettingsProps) {
  const c = usePalette();
  const [value, set] = useState(data.identity ?? agents.identity);
  const [picking, setPicking] = useState(false);
  const change = (avatar: string) => set((prev) => ({ ...prev, avatar }));
  const [custom, setCustom] = useState("");
  return (
    <>
      <View style={{ alignItems: "center", paddingVertical: 12 }}>
        <AgentAvatar size={100} identity={value} />
      </View>
      <Section plain title="Имя">
        <Field
          label="Имя агента"
          testID="agent-name"
          value={value.name}
          maxLength={32}
          onChangeText={(name) => set((prev) => ({ ...prev, name }))}
        />
      </Section>
      <Section title="Аватар" plain>
        <View style={s.wrap}>
          {["", "👻", "🪐", "🦊", "🤖", "🦉"].map((item, i) => (
            <Pressable
              key={i}
              testID={"agent-avatar-" + i}
              accessibilityRole="button"
              accessibilityLabel={item || "Аватар Void"}
              accessibilityState={{ selected: item === value.avatar }}
              onPress={() => {
                change(item);
                setCustom("");
              }}
              style={({ pressed }) => ({
                width: 45,
                height: 45,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 24,
                borderWidth: 1,
                borderColor: item === value.avatar ? c.accent : c.line,
                backgroundColor: item === value.avatar ? c.limeSoft : c.surface,
                opacity: pressed ? 0.65 : 1,
              })}
            >
              <AgentAvatar size={31} identity={{ ...value, avatar: item }} />
            </Pressable>
          ))}
        </View>
        <Button
          icon="image-plus"
          label={picking ? "Подготовка фото…" : "Выбрать фото"}
          disabled={busy}
          testID="agent-photo"
          press={() =>
            run(async () => {
              const photo = await choosePhoto();
              if (!photo) return;
              setPicking(true);
              try {
                change(await agents.send<string>("avatar", photo));
                setCustom("");
              } finally {
                setPicking(false);
              }
            })
          }
        />
        <Field
          label="Свой эмодзи"
          maxLength={20}
          placeholder="Или вставь эмодзи"
          value={custom}
          onChangeText={(v) => {
            setCustom(v);
            if (v && /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f]+$/u.test(v)) change(v);
          }}
        />
      </Section>
      <Button
        label="Сохранить"
        primary
        testID="agent-save-identity"
        disabled={!value.name.trim() || busy || (!!custom && custom !== value.avatar)}
        press={() =>
          run(async () => {
            await agents.send("identity", value);
            await refresh();
            agents.wake();
            back();
          })
        }
      />
      <Button
        label="Вернуть Void"
        quiet
        press={() => {
          set({ ...value, name: "Void", avatar: "" });
          setCustom("");
        }}
      />
    </>
  );
}
function Connection(props: SettingsProps) {
  const { agents, data, run, refresh, busy, login, setLogin } = props;
  const c = usePalette();
  const [provider, select] = useState<Provider>("codex");
  const [isolated, isolate] = useState(false);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [adding, add] = useState(false);
  const [remove, askRemove] = useState("");
  const ready = data.runtimes.filter((r) => r.status === "ready");
  const current = data.runtimes.find((r) => r.id === login?.id);
  const waiting = !!login?.url && (!current || current.status === "login");
  const primaryPossible =
    data.primary && !data.runtimes.some((r) => r.target === "primary" && r.provider === provider);
  const primary = primaryPossible && (!data.isolated || !isolated);
  const label = providerNames[provider];
  const nameBase = label + (primary ? " · сервер" : "");
  const defaultName = () => {
    let candidate = nameBase;
    for (let i = 2; data.runtimes.some((r) => r.name === candidate); i++) candidate = nameBase + " " + i;
    return candidate;
  };
  const connectionName = name.trim() || defaultName();
  const duplicate = data.runtimes.some((r) => r.name.toLowerCase() === connectionName.toLowerCase());
  const legacy = !data.primary && !data.isolated;
  const disconnect = (id: string) =>
    run(async () => {
      await agents.send("disconnect", id);
      if (login?.id === id) setLogin();
      askRemove("");
      await refresh();
      agents.wake();
    });
  const start = (id: string) => {
    agents.chooseSubscription(id);
    props.start(id);
  };
  return (
    <>
      {!data.canConnect ? (
        <Hint>Подключение CLI недоступно. Проверь вход в Doompile и настройки сервера.</Hint>
      ) : waiting && login?.url ? (
        <Section title={"Заверши вход · " + providerNames[login.provider ?? "codex"]} plain>
          {!!login.code && (
            <>
              <Hint>Скопируй код, открой страницу OpenAI и введи его там. Затем вернись сюда.</Hint>
              <Text
                selectable
                testID="agent-device-code"
                style={{ fontWeight: "600", color: c.text, fontSize: 23, letterSpacing: 1.6 }}
              >
                {login.code}
              </Text>
              <Copy text={login.code} label="Скопировать код" />
            </>
          )}
          {login.provider === "claude" && (
            <Hint>Авторизуйся в Claude и вставь сюда код подтверждения с открывшейся страницы.</Hint>
          )}
          <Button
            primary
            icon="arrow-up-right"
            label={login.provider === "claude" ? "Войти в Claude" : "Войти через ChatGPT"}
            press={() =>
              run(async () => {
                await Linking.openURL(login.url!);
              })
            }
          />
          {login.provider === "claude" && (
            <>
              <Field
                label="Код подтверждения Claude"
                testID="agent-claude-code"
                autoCorrect={false}
                autoCapitalize="none"
                secureTextEntry
                value={code}
                placeholder="Код подтверждения"
                maxLength={2048}
                onChangeText={setCode}
              />
              <Button
                label="Подтвердить"
                testID="agent-authorize"
                disabled={busy || !code.trim()}
                press={() =>
                  run(async () => {
                    await agents.send("authorize", { id: login.id, code: code.trim() });
                    setCode("");
                    await refresh();
                  })
                }
              />
            </>
          )}
          <Hint>Код используется только для входа в CLI. Не отправляй его в чат.</Hint>
          <Button quiet label="Отменить вход" disabled={busy} press={() => disconnect(login.id)} />
        </Section>
      ) : adding || !data.runtimes.length ? (
        <Section plain title="Выбери провайдера">
          <View style={s.inline}>
            {(["codex", "claude"] as const).map((item) => (
              <Button
                key={item}
                grow
                label={providerNames[item]}
                selected={item === provider}
                testID={"agent-provider-" + item}
                disabled={item === "claude" && legacy}
                press={() => {
                  select(item);
                  setName("");
                  isolate(false);
                }}
              />
            ))}
          </View>
          {primaryPossible && data.isolated && (
            <Section>
              <Line
                label="Основная сессия сервера"
                detail="Уже выполнен вход в CLI. Доступны задачи на доработку."
                selected={!!primary}
                icon="monitor"
                testID="agent-primary"
                press={() => isolate(false)}
              />
              <Line
                label="Отдельная подписка"
                detail="Новый вход в изолированном контейнере"
                selected={!primary}
                icon="user"
                testID="agent-isolated"
                last
                press={() => isolate(true)}
              />
            </Section>
          )}
          {!primaryPossible && (
            <Hint>
              Войди в {label} со своей подпиской. Для неё Doompile запустит CLI в отдельном контейнере на
              сервере.
            </Hint>
          )}
          <Field
            label="Название подписки"
            maxLength={64}
            testID="agent-account-name"
            value={name}
            onChangeText={setName}
            placeholder={defaultName()}
          />
          {duplicate && <Hint alert>Выбери другое название подписки.</Hint>}
          <Button
            primary
            label={primary ? "Использовать сессию " + label : "Подключить " + label}
            testID="agent-connect"
            disabled={busy || duplicate || (!primary && !data.isolated && !legacy)}
            press={() =>
              run(async () => {
                const next = await agents.send<AgentLogin>(
                  "connect",
                  legacy
                    ? connectionName
                    : { name: connectionName, provider, target: primary ? "primary" : "isolated" },
                );
                setLogin(next);
                setCode("");
                add(false);
                setName("");
                await refresh();
                agents.wake();
              })
            }
          />
          {adding && <Button quiet label="Отменить" press={() => add(false)} />}
        </Section>
      ) : current?.status === "ready" ? (
        <Section plain title={current.name + " подключён"}>
          <Hint>
            Можно написать первое сообщение. Для поиска по библиотеке выбери папки в разделе «Доступ».
          </Hint>
          <StartButton {...props} start={() => start(current.id)} runtime={current.id} />
        </Section>
      ) : null}
      {!!data.runtimes.length &&
        data.runtimes
          .filter((r) => !waiting || r.id !== login?.id)
          .map((r) => {
            const preferred = r.id === agents.subscription?.id;
            const subscription = agents.subscriptions.find((s) => s.id === r.id);
            return (
              <Section key={r.id}>
                <Line
                  label={r.name}
                  icon={r.target === "primary" ? "monitor" : "user"}
                  detail={[
                    providerNames[r.provider ?? "codex"],
                    r.target === "primary" ? "Сервер" : "Контейнер",
                    connectionState(r),
                  ].join(" · ")}
                  selected={preferred}
                  last
                />
                <View style={[s.inset, { paddingTop: 0 }]}>
                  {r.status === "ready" && <Quota detail colors={c} quota={subscription?.quota ?? r.quota} />}
                  {r.status === "ready" && r.provider === "claude" && !r.quota?.windows.length && (
                    <Hint>Claude сообщает лимиты во время работы, когда они доступны.</Hint>
                  )}
                  {r.status === "login" && (
                    <Hint>Вход не завершён. Если страница закрыта, отключи подписку и начни заново.</Hint>
                  )}
                  {r.status === "offline" && <Hint alert>Подключи подписку заново.</Hint>}
                  {r.volatile && <Hint alert>Вход сохранится до перезапуска сервера.</Hint>}
                  {!!r.services.length && (
                    <Hint>{r.services.map((service) => service.name).join(" · ")}</Hint>
                  )}
                  {remove === r.id ? (
                    <>
                      <Hint alert>
                        Активные задачи остановятся. Связанные наборы прав отключатся.
                        {r.target === "primary" ? " Серверная сессия CLI останется активной." : ""}
                      </Hint>
                      <View style={s.wrap}>
                        <Button label="Оставить" press={() => askRemove("")} />
                        <Button
                          danger
                          label="Отключить подписку"
                          disabled={busy}
                          press={() => disconnect(r.id)}
                        />
                      </View>
                    </>
                  ) : (
                    <View style={s.wrap}>
                      {r.status === "ready" && (
                        <Button icon="square-pen" label="Новый чат" press={() => start(r.id)} />
                      )}
                      {r.status !== "offline" && (
                        <Button
                          quiet
                          icon="refresh-cw"
                          label="Обновить"
                          disabled={busy}
                          press={() =>
                            run(async () => {
                              await agents.send("refresh", r.id);
                              if (r.status === "ready") await agents.send("quota", r.id);
                              await refresh();
                            })
                          }
                        />
                      )}
                      <Button quiet danger label="Отключить" press={() => askRemove(r.id)} />
                    </View>
                  )}
                </View>
              </Section>
            );
          })}
      {!!data.runtimes.length && !adding && !waiting && data.canConnect && (
        <Button
          icon="plus"
          label={ready.length ? "Ещё одна подписка" : "Добавить провайдера"}
          testID="agent-add-account"
          press={() => {
            setLogin();
            add(true);
            setName("");
            setCode("");
          }}
        />
      )}
    </>
  );
}
function Instructions({
  agents,
  profile,
  change,
  run,
  global = false,
}: Pick<SettingsProps, "agents" | "run"> & {
  profile: AgentProfile;
  change: (patch: Partial<AgentProfile>) => void;
  global?: boolean;
}) {
  const [history, set] = useState<InstructionVersion[]>();
  const skills = profile.skills;
  const edit = (index: number, patch: Partial<(typeof skills)[number]>) =>
    change({ skills: skills.map((item, k) => (k === index ? { ...item, ...patch } : item)) });
  const label = global ? "Общие инструкции" : "Личные инструкции";
  return (
    <Section plain title={label}>
      <Field
        label={label}
        placeholder={
          global
            ? "Как отвечать и какие принципы соблюдать"
            : "Например, сохрани стиль и покажи правки перед применением"
        }
        testID="agent-instructions"
        multiline
        maxLength={8000}
        value={profile.instructions}
        onChangeText={(instructions) => change({ instructions })}
      />
      <Hint>
        Сначала общие инструкции, затем личные, включённые навыки и твоя задача. Изменить права через текст
        нельзя.
      </Hint>
      {!global &&
        skills.map((skill, i) => (
          <Section key={i}>
            <View style={s.inset}>
              <Field
                label="Название навыка"
                placeholder="Навык"
                maxLength={64}
                value={skill.name}
                onChangeText={(name) => edit(i, { name })}
              />
              <Field
                label="Инструкции навыка"
                placeholder="Когда и что делать"
                multiline
                maxLength={8000}
                value={skill.text}
                onChangeText={(text) => edit(i, { text })}
              />
              <View style={s.wrap}>
                <Button
                  label={skill.enabled ? "Включён" : "Выключен"}
                  selected={skill.enabled}
                  press={() => edit(i, { enabled: !skill.enabled })}
                />
                <Button
                  quiet
                  danger
                  label="Удалить навык"
                  press={() => change({ skills: skills.filter((_, k) => k !== i) })}
                />
              </View>
            </View>
          </Section>
        ))}
      <View style={s.wrap}>
        {!global && skills.length < 12 && (
          <Button
            icon="plus"
            label="Добавить навык"
            testID="agent-add-skill"
            press={() => change({ skills: [...skills, { name: "", text: "", enabled: true }] })}
          />
        )}
        {!!profile.version && (
          <Button
            icon="history"
            label={history ? "Скрыть историю" : "Версии"}
            press={() =>
              history
                ? set(undefined)
                : run(async () => {
                    set(await agents.send<InstructionVersion[]>("versions", global ? "global" : profile.id));
                  })
            }
          />
        )}
      </View>
      {history && (
        <>
          <Hint>
            Выбери версию для восстановления текста. Права останутся прежними. Для применения нажми
            «Сохранить».
          </Hint>
          {history.map((v) => (
            <Line
              key={v.version}
              label={"Версия " + v.version}
              detail={v.instructions || "Без инструкций"}
              press={() => {
                change({ instructions: v.instructions, skills: v.skills });
                set(undefined);
              }}
            />
          ))}
        </>
      )}
    </Section>
  );
}
function Editor(props: SettingsProps) {
  const { agents, data, notes, run, busy, state, refresh, back } = props;
  const global = state.page === "global";
  const [profile, set] = useState<AgentProfile>(
    state.page === "profile"
      ? state.profile
      : { ...emptyProfile("agent"), instructions: data.instructions, version: data.instructionVersion },
  );
  const change = (patch: Partial<AgentProfile>) => set((p) => ({ ...p, ...patch }));
  const account = data.runtimes.find((r) => r.id === profile.runtime);
  const [expiry, chooseExpiry] = useState("");
  const [review, setReview] = useState(false);
  const base = { profile, change };
  const save = () =>
    run(async () => {
      if (global) {
        await agents.send("instructions", { instructions: profile.instructions, version: profile.version });
        await refresh();
        back();
      } else {
        const saved = await agents.send<AgentProfile>("profile", profile);
        await refresh();
        props.saved(saved);
      }
    });
  const ends = profile.expires && new Date(profile.expires).toLocaleString("ru-RU");
  const expired = !!profile.expires && profile.expires <= Date.now();
  return (
    <>
      {!global && (
        <>
          <Section title="Название набора прав" plain>
            {profile.channel === "agent" && !profile.rules.length && (
              <Hint>Без выбранных папок доступны только сообщения и их вложения.</Hint>
            )}
            <Field
              label="Название"
              testID="agent-profile-name"
              placeholder="Название"
              value={profile.name}
              onChangeText={(name) => change({ name })}
              maxLength={64}
            />
            <View style={s.wrap}>
              <Button label="Включён" selected={profile.enabled} press={() => change({ enabled: true })} />
              <Button label="Отключён" selected={!profile.enabled} press={() => change({ enabled: false })} />
            </View>
          </Section>
          {profile.channel !== "mcp" && (
            <Section title="Подключение">
              <Line
                label="Любая подписка"
                selected={!profile.runtime}
                press={() => change({ runtime: null, services: [] })}
                last={!data.runtimes.length}
              />
              {data.runtimes.map((r) => (
                <Line
                  label={r.name}
                  key={r.id}
                  icon="user"
                  detail={connectionState(r)}
                  selected={profile.runtime === r.id}
                  press={() => {
                    if (profile.runtime !== r.id) change({ runtime: r.id, services: [] });
                  }}
                />
              ))}
            </Section>
          )}
          {profile.channel === "support" ? (
            <Hint>
              Для разбора доступны только жалоба и приложенную диагностику. Доступ к заметкам, устройствам и
              другим сервисам закрыт.
            </Hint>
          ) : (
            <BranchAccess
              {...base}
              notes={notes}
              blocked={data.exposures.filter((e) => e.profile === profile.id).map((e) => e.note)}
            />
          )}
          {profile.channel === "agent" && (
            <>
              <DeviceAccess {...base} devices={data.devices} local={agents.device} />
              <ServiceAccess {...base} account={account} />
            </>
          )}
          <Section title="Срок доступа" plain>
            <View style={s.wrap}>
              {[
                ["Без срока", 0],
                ["Час", 1],
                ["Сутки", 24],
                ["Неделя", 168],
              ].map(([label, h]) => (
                <Button
                  key={label}
                  label={String(label)}
                  selected={expiry === label || (!h && !profile.expires && !profile.once)}
                  press={() => {
                    chooseExpiry(String(label));
                    change({ once: false, expires: h ? Date.now() + Number(h) * 3600000 : null });
                  }}
                />
              ))}
              {profile.channel !== "mcp" && (
                <Button
                  label="Одно поручение"
                  selected={profile.once}
                  press={() => {
                    chooseExpiry("");
                    change({ expires: null, once: true });
                  }}
                />
              )}
            </View>
            {!!ends && <Hint alert={expired}>{(expired ? "Истёк " : "До ") + ends}</Hint>}
          </Section>
        </>
      )}
      {profile.channel !== "mcp" && <Instructions {...base} global={global} agents={agents} run={run} />}
      {!global && !!profile.id && (
        <Hint>
          {profile.channel === "mcp"
            ? "После изменения прав подключи внешний клиент заново."
            : "Изменения остановят активные задачи с этим набором прав. Внешним клиентам потребуется новый вход."}
        </Hint>
      )}
      {review && (
        <Hint emphasis>
          Разрешён доступ ко всей библиотеке в пределах выбранных правил. Проверь исключения и доступ к Daily
          Inbox.
        </Hint>
      )}
      <View style={s.inline}>
        <Button grow label="Отменить" press={back} />
        <Button
          grow
          primary
          label={review ? "Подтверждаю" : "Сохранить"}
          disabled={busy || !profile.name.trim() || profile.skills.some((k) => !k.name.trim())}
          testID="agent-save-profile"
          press={() =>
            !review &&
            !global &&
            profile.enabled &&
            profile.rules.some((r) => r.root === "*" && r.actions.read !== "deny")
              ? setReview(true)
              : save()
          }
        />
      </View>
    </>
  );
}
export function AgentSettings(props: SettingsProps) {
  const { agents, state, data, open, notes, refresh, run, start } = props;
  const url = agents.origin + "/mcp";
  const [clearKeys, confirm] = useState(false);
  const [revoke, askRevoke] = useState("");
  const ready = data.runtimes.filter((r) => r.status === "ready");
  const assistants = data.profiles.filter((p) => p.channel === "agent");
  const grants = data.profiles.filter((p) => p.channel === "mcp");
  const reports = data.profiles.filter((p) => p.channel === "support");
  const edit = (profile: AgentProfile) => open({ page: "profile", profile });
  const rows = (items: AgentProfile[]) =>
    items.map((p, index) => {
      const status = !p.enabled
        ? "Отключён"
        : p.expires && p.expires <= Date.now()
          ? "Срок истёк"
          : p.once && data.usedProfiles?.includes(p.id)
            ? "Уже использован"
            : p.once
              ? "На одно поручение"
              : "";
      const detail =
        p.channel === "mcp"
          ? p.rules.some((r) => r.actions.read !== "deny")
            ? "Правил доступа · " + p.rules.length
            : "Заметки не выбраны"
          : p.channel === "support"
            ? "Разбор обращения"
            : accessSummary(p);
      const account = data.runtimes.find((r) => r.id === p.runtime);
      return (
        <Line
          key={p.id}
          label={p.name}
          detail={[status, account?.name, detail].filter(Boolean).join(" · ")}
          icon={p.channel === "mcp" ? "globe2" : p.channel === "support" ? "circle-alert" : "lock-keyhole"}
          press={() => edit(p)}
          testID={"agent-profile-" + p.id}
          last={index === items.length - 1}
        />
      );
    });
  if (state.page === "profile" || state.page === "global") return <Editor {...props} />;
  if (state.page === "connect") return <Connection {...props} />;
  if (state.page === "identity") return <IdentityEditor {...props} />;
  if (state.page === "access")
    return (
      <>
        <Hint>
          Выбери папки, действия, устройства и сервисы. В чате действует один набор прав. Можно настроить
          отдельные наборы для работы и личных задач.
        </Hint>
        {!!assistants.length && <Section title="В Doompile">{rows(assistants)}</Section>}
        <Button
          label={assistants.length ? "Добавить набор прав" : "Выбрать папки и действия"}
          icon="plus"
          primary={!assistants.length}
          testID="agent-new-profile"
          press={() => edit(newAssistant(agents.subscription?.id))}
        />
        {!!grants.length && <Section title="Только для внешних клиентов">{rows(grants)}</Section>}
        {!!reports.filter((p) => p.instructions || p.runtime || p.skills.length).length && (
          <Section title="Инструкции для обращений">
            {rows(reports.filter((p) => p.instructions || p.runtime || p.skills.length))}
          </Section>
        )}
      </>
    );
  if (state.page === "mcp")
    return (
      <>
        <Section plain title="Другие клиенты">
          <Hint>
            Встроенный {agents.identity.name} уже подключён к Doompile. Для доступа к заметкам из другого
            клиента запусти команду на его компьютере и подтверди вход.
          </Hint>
          <Hint>
            При входе выбери один сохранённый набор прав. Внешнему клиенту будут доступны только действия с
            заметками.
          </Hint>
          <Hint>Если Codex только добавил сервер, выполни codex mcp login doompile.</Hint>
          <Button
            label="Выбрать папки"
            icon="folder"
            testID="agent-new-mcp"
            press={() => edit(emptyProfile("mcp"))}
          />
        </Section>
        {!!grants.length && <Section title="Отдельные права для внешних клиентов">{rows(grants)}</Section>}
        {(
          [
            ["Codex", "codex mcp add doompile --url " + url],
            [
              "Claude Code",
              "claude mcp add --transport http --scope user doompile " +
                url +
                " && claude mcp login doompile",
            ],
          ] as const
        ).map(([name, cmd]) => (
          <Section key={name}>
            <View style={s.inset}>
              <Hint emphasis>{name}</Hint>
              <Hint selectable>{cmd}</Hint>
              <Copy label={"Скопировать для " + name} text={cmd} />
            </View>
          </Section>
        ))}
        <Section plain title="Адрес MCP">
          <Hint selectable>{url}</Hint>
          <Copy label="Скопировать адрес" text={url} />
        </Section>
        {!!data.connections.length && (
          <Section plain title="Активные подключения">
            {data.connections.map((grant) => (
              <Section key={grant.id}>
                <Line
                  label={grant.client + " · " + data.profiles.find((p) => p.id === grant.profile)?.name}
                  icon="globe2"
                  detail={
                    "Сеанс " + grant.id.slice(0, 6) + " · до " + new Date(grant.until).toLocaleString("ru-RU")
                  }
                  last
                />
                <View style={s.inset}>
                  {revoke === grant.id ? (
                    <>
                      <Hint alert>
                        Запросы этого подключения остановятся. Для нового доступа потребуется вход.
                      </Hint>
                      <View style={s.wrap}>
                        <Button label="Оставить" press={() => askRevoke("")} />
                        <Button
                          danger
                          label="Отозвать доступ"
                          disabled={props.busy}
                          press={() =>
                            run(async () => {
                              await agents.send("revokeMcp", grant.id);
                              askRevoke("");
                              await refresh();
                              agents.wake();
                            })
                          }
                        />
                      </View>
                    </>
                  ) : (
                    <Button quiet danger label="Отключить" press={() => askRevoke(grant.id)} />
                  )}
                </View>
              </Section>
            ))}
          </Section>
        )}
      </>
    );
  const canTry = ready.some((r) =>
    assistants.some(
      (p) =>
        (!p.runtime || p.runtime === r.id) && p.enabled && !p.once && (!p.expires || p.expires > Date.now()),
    ),
  );
  const waiting = data.runtimes.some((r) => r.status === "login");
  const current = data.identity ?? agents.identity;
  return (
    <>
      <Section>
        <Line
          label={current.name}
          detail="Имя и аватар"
          aside={<AgentAvatar identity={current} size={48} />}
          press={() => open({ page: "identity" })}
          testID="agent-identity"
          last
        />
      </Section>
      <Section>
        <Line
          label="Провайдеры"
          icon="monitor"
          testID="agent-accounts"
          detail={
            waiting
              ? "Заверши вход"
              : ready.map((r) => r.name).join(" · ") || "Подключить Codex или Claude Code"
          }
          press={() => open({ page: "connect" })}
        />
        <Line
          label="Доступ"
          icon="lock-keyhole"
          detail={
            assistants.length ? assistants.map((p) => p.name).join(" · ") : "Папки, устройства и сервисы"
          }
          testID="agent-access"
          press={() => open({ page: "access" })}
        />
        <Line
          label="Инструкции"
          icon="list-checks"
          detail="Как отвечать и выполнять задачи"
          testID="agent-global"
          press={() => open({ page: "global" })}
          last={!canTry}
        />
        {canTry && (
          <Line
            label="Проверить инструкции"
            icon="play"
            testID="agent-try"
            press={() => start("", true)}
            last
          />
        )}
      </Section>
      <Section>
        <Line
          label="Другие клиенты"
          icon="globe2"
          detail={
            data.connections.length
              ? "Подключений · " + data.connections.length
              : "Доступ из Codex и Claude Code"
          }
          testID="agent-mcp"
          press={() => open({ page: "mcp" })}
          last
        />
      </Section>
      {!!data.exposures.length && (
        <Section title="Изменился доступ после перемещения" plain>
          <Hint>До твоего решения доступ к перемещённой заметке закрыт.</Hint>
          {data.exposures.map((e) => (
            <Section key={e.profile + e.note}>
              <Line
                label={notes.find((n) => n.id === e.note)?.title || "Без названия"}
                detail={e.name}
                icon="lock-keyhole"
                last
              />
              <View style={[s.wrap, { padding: 12, paddingTop: 0 }]}>
                {[false, true].map((allow) => (
                  <Button
                    label={allow ? "Разрешить" : "Исключить"}
                    key={String(allow)}
                    press={() =>
                      run(async () => {
                        await agents.send("exposure", {
                          note: e.note,
                          revision: e.revision,
                          profile: e.profile,
                          version: data.profiles.find((p) => p.id === e.profile)?.version,
                          allow,
                        });
                        await refresh();
                      })
                    }
                  />
                ))}
              </View>
            </Section>
          ))}
        </Section>
      )}
      {(!!Object.keys(agents.shortcuts).length || !!agents.previousShortcuts) && (
        <Section title="Горячие клавиши этого устройства" plain>
          {Object.entries(agents.shortcuts).map(([k, v]) => (
            <Hint key={k}>
              {(
                {
                  capture: "Быстрая заметка",
                  search: "Поиск",
                  "new-note": "Новая заметка",
                  meeting: "Встреча",
                  photo: "Фото",
                } as Record<string, string>
              )[k] +
                " · " +
                commandKey +
                " + Shift + " +
                v}
            </Hint>
          ))}
          {agents.previousShortcuts && (
            <Button
              label="Отменить последнее изменение"
              icon="undo2"
              testID="agent-shortcut-undo"
              disabled={props.busy}
              press={() =>
                run(async () => {
                  if (
                    !agents.previousShortcuts ||
                    !(await agents.updateShortcuts(agents.previousShortcuts, true))
                  )
                    throw Error("Не удалось вернуть сочетания клавиш.");
                  confirm(false);
                })
              }
            />
          )}
          {!!Object.keys(agents.shortcuts).length && (
            <Button
              label={clearKeys ? "Подтвердить сброс" : "Вернуть стандартные сочетания"}
              disabled={props.busy}
              press={() =>
                clearKeys
                  ? run(async () => {
                      if (!(await agents.updateShortcuts({})))
                        throw Error("Не удалось вернуть стандартные сочетания.");
                      confirm(false);
                    })
                  : confirm(true)
              }
            />
          )}
        </Section>
      )}
    </>
  );
}
