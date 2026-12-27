import { useEffect, useRef, useState } from "react";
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
import { commandKey } from "./Ui";

export type Manage =
  | { page: "settings" }
  | { page: "connect" }
  | { page: "global" }
  | { page: "mcp" }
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
  start: (id: string, preview?: boolean) => void;
};
export const profileKinds = { agent: "Помощник", support: "Поддержка", mcp: "Доступ по MCP" };
export const connectionState = (r: AgentRuntime) =>
  r.status === "ready"
    ? r.scanning
      ? "Ищу сервисы…"
      : r.limited
        ? "Подключён · сервисы недоступны"
        : "Подключён · сервисов " + r.services.length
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
function Connection({ agents, data, run, refresh, busy }: SettingsProps) {
  const [login, setLogin] = useState<AgentLogin>();
  const [name, setName] = useState("");
  const [remove, askRemove] = useState("");
  const [pending, setPending] = useState("");
  const c = usePalette();
  const poll = useRef(false);
  const id = login?.id || pending || data.runtimes.find((r) => r.status === "login" || r.scanning)?.id;
  useEffect(() => {
    if (!id) return;
    let active = true;
    const timer = setInterval(async () => {
      if (poll.current || busy) return;
      poll.current = true;
      try {
        const account = await agents.send<AgentRuntime>("status", id);
        if (!active) return;
        if (account.status !== "login") setLogin(undefined);
        if (!account.scanning && account.status !== "login") setPending("");
        if (account.status !== "login") await refresh();
      } catch {
        /* The refresh button also reports connection failures. */
      } finally {
        poll.current = false;
      }
    }, 2500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [id, busy, agents.send]);
  return (
    <>
      <Section title="Отдельный вход для каждого аккаунта" plain>
        <Hint>
          Серверный Codex использует выбранный аккаунт ChatGPT. Доступные инструменты зависят от его настроек и
          рабочего пространства. История чатов ChatGPT сюда не переносится.
        </Hint>
        {data.runtimes.map((r) => (
          <Section key={r.id}>
            <Line label={r.name} icon="user" detail={connectionState(r)} last />
            <View style={s.inset}>
              {r.volatile && <Hint alert>Вход сохранится до перезапуска сервера.</Hint>}
              {!!r.services.length && <Hint>{r.services.map((service) => service.name).join(" · ")}</Hint>}
              {remove === r.id ? (
                <>
                  <Hint alert>Активные поручения остановятся, а закреплённые профили отключатся.</Hint>
                  <View style={s.wrap}>
                    <Button label="Оставить" press={() => askRemove("")} />
                    <Button
                      danger
                      label="Отключить аккаунт"
                      disabled={busy}
                      press={() =>
                        run(async () => {
                          await agents.send("disconnect", r.id);
                          setLogin(undefined);
                          setPending("");
                          await refresh();
                        })
                      }
                    />
                  </View>
                </>
              ) : (
                <View style={s.wrap}>
                  <Button
                    icon="refresh-cw"
                    label="Обновить"
                    disabled={busy}
                    press={() =>
                      run(async () => {
                        await agents.send("refresh", r.id);
                        setPending(r.id);
                        await refresh();
                      })
                    }
                  />
                  <Button danger quiet label="Отключить" press={() => askRemove(r.id)} />
                </View>
              )}
            </View>
          </Section>
        ))}
        {!data.canConnect ? (
          <Hint>Подключения Codex доступны владельцу настроенного сервера.</Hint>
        ) : login ? (
          <Section>
            <View style={s.inset}>
              <Hint emphasis>
                Введи одноразовый код на странице OpenAI. При необходимости включи вход по коду устройства в
                настройках безопасности ChatGPT.
              </Hint>
              <Text
                selectable
                testID="agent-device-code"
                style={{ fontWeight: "600", color: c.text, fontSize: 23, letterSpacing: 1.6 }}
              >
                {login.code}
              </Text>
              <Hint>Используй только свой код. Никому его не отправляй.</Hint>
              <Copy text={login.code} label="Скопировать код" />
              <Button
                primary
                icon="arrow-up-right"
                label="Войти через ChatGPT"
                press={() =>
                  run(async () => {
                    await Linking.openURL(login.url);
                  })
                }
              />
            </View>
          </Section>
        ) : (
          <>
            <Field
              label="Название подключения"
              placeholder="Например, Рабочий ChatGPT"
              value={name}
              onChangeText={setName}
              maxLength={64}
              testID="agent-account-name"
            />
            <Button
              primary
              icon="plus"
              label="Подключить ChatGPT"
              disabled={!name.trim() || busy}
              testID="agent-connect"
              press={() =>
                run(async () => {
                  setLogin(await agents.send<AgentLogin>("connect", name.trim()));
                  setName("");
                  await refresh();
                })
              }
            />
          </>
        )}
      </Section>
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
  const label = global ? "Общие инструкции" : "Инструкции профиля";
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
        Сначала общие инструкции, затем профиль, включённые навыки и твоя задача. Изменить права через текст нельзя.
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
            Выбери версию для восстановления текста. Права останутся прежними. Для применения нажми «Сохранить».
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
  const { agents, data, notes, run, busy, state, refresh, open } = props;
  const global = state.page === "global";
  const [profile, set] = useState<AgentProfile>(
    state.page === "profile"
      ? state.profile
      : { ...emptyProfile("agent"), instructions: data.instructions, version: data.instructionVersion },
  );
  const change = (patch: Partial<AgentProfile>) => set((p) => ({ ...p, ...patch }));
  const account = data.runtimes.find((r) => r.id === profile.runtime);
  const [expiry, chooseExpiry] = useState("");
  const back = () => open({ page: "settings" });
  const [review, setReview] = useState(false);
  const base = { profile, change };
  const save = () =>
    run(async () => {
      if (global)
        await agents.send("instructions", { instructions: profile.instructions, version: profile.version });
      else await agents.send("profile", profile);
      await refresh();
      back();
    });
  const ends = profile.expires && new Date(profile.expires).toLocaleString("ru-RU");
  const expired = !!profile.expires && profile.expires <= Date.now();
  return (
    <>
      {!global && (
        <>
          <Section title={profileKinds[profile.channel]} plain>
            <Field
              label="Имя профиля"
              testID="agent-profile-name"
              placeholder="Имя профиля"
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
                label="Выбирать перед запуском"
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
              Поддержка получает только жалобу и приложенную диагностику. Доступ к заметкам, устройствам и другим
              сервисам закрыт.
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
          Изменения остановят незавершённые поручения профиля.
          {profile.channel === "mcp" ? " Для MCP потребуется новый вход." : ""}
        </Hint>
      )}
      {review && (
        <Hint emphasis>
          Разрешён доступ ко всей библиотеке в пределах выбранных правил. Проверь исключения и доступ к Daily Inbox.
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
  const create = (channel: AgentProfile["channel"]) => open({ page: "profile", profile: emptyProfile(channel) });
  if (state.page === "profile" || state.page === "global") return <Editor {...props} />;
  if (state.page === "connect") return <Connection {...props} />;
  if (state.page === "mcp")
    return (
      <>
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
                      <Hint alert>Запросы этого подключения остановятся. Для нового доступа потребуется вход.</Hint>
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
        <Section plain title="Подключить Doompile к ChatGPT">
          <Hint>1. Создай профиль MCP и выбери заметки и действия, доступные этому подключению.</Hint>
          <Button label="Создать профиль MCP" icon="plus" testID="agent-new-mcp" press={() => create("mcp")} />
          <Hint>2. На сайте ChatGPT открой плагины. Нажми «+», добавь свой MCP-сервер и выбери OAuth.</Hint>
          <Hint selectable emphasis>
            {url}
          </Hint>
          <Copy label="Скопировать адрес" text={url} />
          <Hint>
            3. Войди в Doompile и подтверди профиль. Запросы появятся в списке диалогов. Доступность записи зависит
            от режима ChatGPT.
          </Hint>
          <Hint>
            Через MCP доступны заметки. Настройки приложения, устройства и другие подключения остаются закрыты.
          </Hint>
        </Section>
      </>
    );
  const counts = data.runtimes.filter((r) => r.status === "ready").length;
  const canTry = data.profiles.some(
    (p) => p.channel === "agent" && p.enabled && !p.once && (!p.expires || p.expires > Date.now()),
  );
  return (
    <>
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
      <Section title="Подключения">
        <Line
          label="Аккаунты ChatGPT"
          detail={counts ? "Подключено аккаунтов · " + counts : "Войти для работы через Codex"}
          testID="agent-accounts"
          icon="user"
          press={() => open({ page: "connect" })}
        />
        <Line
          label="Doompile в ChatGPT"
          detail="Адрес MCP и доступ к заметкам"
          icon="globe2"
          press={() => open({ page: "mcp" })}
          last
          testID="agent-mcp"
        />
      </Section>
      <Section title="Профили и права" plain>
        {!!data.profiles.length && (
          <Section>
            {data.profiles.map((profile, i) => {
              const expired = profile.expires !== null && profile.expires <= Date.now();
              const account = data.runtimes.find((r) => r.id === profile.runtime);
              const info = [
                profileKinds[profile.channel],
                account?.name,
                profile.enabled ? (expired ? "Истёк" : profile.once ? "Одно поручение" : "") : "Отключён",
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <Line
                  key={profile.id}
                  label={profile.name}
                  detail={info}
                  last={i === data.profiles.length - 1}
                  icon={
                    profile.channel === "mcp" ? "globe2" : profile.channel === "support" ? "circle-alert" : "users"
                  }
                  press={() => open({ page: "profile", profile })}
                  testID={"agent-profile-" + profile.id}
                />
              );
            })}
          </Section>
        )}
        <View style={s.wrap}>
          <Button label="Помощник" icon="plus" testID="agent-new-profile" press={() => create("agent")} />
          <Button label="Профиль MCP" icon="plus" testID="agent-add-mcp" press={() => create("mcp")} />
          <Button label="Поддержка" icon="plus" press={() => create("support")} />
        </View>
        <Hint>У каждого профиля свои права. Новые профили не видят библиотеку, пока ты не выберешь ветки.</Hint>
      </Section>
      <Section title="Поведение">
        <Line
          label="Общие инструкции"
          detail="Действуют для всех встроенных агентов"
          icon="file-text"
          testID="agent-global"
          press={() => open({ page: "global" })}
          last={!canTry}
        />
        {canTry && (
          <Line
            label="Проверить инструкции"
            detail="На примере, без доступа к данным и командам"
            icon="check"
            testID="agent-try"
            press={() => start("", true)}
            last
          />
        )}
      </Section>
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
                  if (!agents.previousShortcuts || !(await agents.updateShortcuts(agents.previousShortcuts, true)))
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
      {data.profiles.some((p) => p.channel === "agent" && p.enabled) && (
        <Button primary label="Начать диалог" press={() => start("")} />
      )}
    </>
  );
}
