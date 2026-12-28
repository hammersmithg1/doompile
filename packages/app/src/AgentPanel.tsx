import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import { AgentSettings, connectionState, type Manage } from "./AgentSettings";
import { BackLayer } from "./BackLayer";
import { Selection, ThreadRow, Timeline } from "./AgentTimeline";
import { AgentPalette, Button, Field, Heading, Hint, Line, Section, s, usePalette } from "./AgentUI";
import {
  diagnosticLabels,
  diagnosticSummary,
  inProgress,
  type AgentEvent,
  type AgentProfile,
  type AgentSnapshot,
  type AgentThread,
  type ThreadFilter,
  type Diagnostic,
} from "./agents";
import type { AgentControls } from "./agent-client";
import { commandKey, Icon, IconButton, useDesktop, useHover } from "./Ui";
import type { AppColors } from "./theme";
import type { NoteSummary } from "./types";
import { uuid } from "./model";

export function AgentButton({
  control,
  colors,
  compact = false,
}: {
  control: AgentControls;
  colors: AppColors;
  compact?: boolean;
}) {
  const desktop = useDesktop();
  const { hovered, ...hover } = useHover();
  const { waiting, active, unread } = control.badge;
  const count = waiting || active || unread;
  const status = waiting ? "Ждут решения" : active ? "В работе" : "Новые";
  const label = "Агенты" + (count ? " · " + status + " " + count : "");
  return (
    <Pressable
      {...(desktop ? hover : {})}
      testID="open-agents"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!control.panel }}
      onPress={() => {
        Keyboard.dismiss();
        if (control.panel) control.close();
        else control.show();
      }}
      style={({ pressed }) => [
        s.inline,
        {
          borderRadius: 8,
          minHeight: desktop ? 34 : 44,
          paddingHorizontal: compact ? 0 : 10,
          minWidth: desktop ? 34 : 44,
          justifyContent: "center",
          gap: 10,
          backgroundColor: pressed || hovered ? colors.tool : control.panel ? colors.surface : "transparent",
        },
      ]}
    >
      <Icon name="users" size={desktop ? 18 : 22} color={control.panel ? colors.text : colors.muted} />
      {!compact && (
        <Text style={{ flex: 1, fontSize: 14, color: colors.text, fontWeight: control.panel ? "600" : "500" }}>
          Агенты
        </Text>
      )}
      {!!count && (
        <View
          style={[
            {
              borderRadius: 10,
              backgroundColor: waiting ? colors.lime : colors.limeSoft,
              paddingHorizontal: 7,
              paddingVertical: 2,
            },
            compact && { position: "absolute", top: 2, right: 0, paddingHorizontal: 4, paddingVertical: 0 },
          ]}
        >
          <Text style={{ color: waiting ? colors.onLime : colors.accent, fontSize: 12, fontWeight: "600" }}>
            {count}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

type Page =
  | Manage
  | { page: "threads" }
  | { page: "new"; preview?: boolean }
  | { page: "support" }
  | { page: "chat"; id: string };
const titles = {
  threads: "Агенты",
  new: "Новое поручение",
  support: "Сообщить о проблеме",
  settings: "Настройки агентов",
  connect: "Аккаунты ChatGPT",
  global: "Инструкции",
  profile: "Профиль",
  mcp: "Доступ по MCP",
  chat: "Диалог",
};
type Host = { agents: AgentControls; notes: NoteSummary[]; openNote: (id: string) => void };
const empty: AgentSnapshot = {
  threads: [],
  profiles: [],
  events: [],
  devices: [],
  runtimes: [],
  exposures: [],
  tickets: [],
  connections: [],
  instructions: "",
  instructionVersion: 0,
  moreThreads: false,
  moreEvents: false,
  canConnect: false,
};
function Composer({
  value,
  change,
  send,
  disabled,
  placeholder,
  busy,
}: {
  value: string;
  change: (v: string) => void;
  send: () => void;
  disabled: boolean;
  placeholder: string;
  busy: boolean;
}) {
  const c = usePalette();
  const desktop = useDesktop();
  return (
    <View
      // Move the UITextView, border and send button together. Fabric otherwise
      // positions the focused input ahead of the keyboard layout animation.
      collapsable={Platform.OS !== "ios"}
      style={{
        padding: 13,
        paddingTop: 10,
        backgroundColor: c.background,
        borderTopWidth: 1,
        borderColor: c.line,
      }}
    >
      <View style={{ backgroundColor: c.surface, borderRadius: 16, borderWidth: 1, borderColor: c.line, gap: 3 }}>
        <Field
          testID="agent-message"
          label={placeholder}
          placeholder={placeholder}
          value={value}
          onChangeText={change}
          maxLength={16000}
          multiline
          style={{ minHeight: 64, maxHeight: 145, borderWidth: 0, borderRadius: 16 }}
          onKeyPress={(e) => {
            const k = e.nativeEvent as {
              key: string;
              ctrlKey?: boolean;
              metaKey?: boolean;
              isComposing?: boolean;
            };
            if (
              !disabled &&
              !busy &&
              value.trim() &&
              (k.ctrlKey || k.metaKey) &&
              k.key === "Enter" &&
              !k.isComposing
            ) {
              e.preventDefault();
              send();
            }
          }}
        />
        <View style={[s.inline, { paddingHorizontal: 9, paddingBottom: 8, justifyContent: "flex-end" }]}>
          {desktop && Platform.OS === "web" && <Hint>{commandKey} + ↵</Hint>}
          <Button
            label="Отправить"
            testID="agent-send"
            icon="arrow-up"
            primary
            press={send}
            disabled={disabled || busy || !value.trim()}
          />
        </View>
      </View>
    </View>
  );
}
function visible(p: AgentProfile) {
  return p.enabled && (p.expires === null || p.expires > Date.now());
}
function ThreadList({
  data,
  criteria,
  update,
  open,
  start,
  more,
}: {
  data: AgentSnapshot;
  criteria: ThreadFilter;
  update: (next: ThreadFilter) => void;
  open: (p: Page) => void;
  start: () => void;
  more: () => void;
}) {
  const c = usePalette();
  const { filter } = criteria;
  const [query, search] = useState(criteria.query);
  const set = (next: ThreadFilter["filter"]) => update({ filter: next, query });
  useEffect(() => {
    if (query === criteria.query) return;
    const timer = setTimeout(() => update({ filter, query }), 220);
    return () => clearTimeout(timer);
  }, [criteria, query, update]);
  const list = data.threads;
  const total = data.threadCount ?? list.length;
  return (
    <ScrollView style={s.fill} contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
      {!!data.exposures.length && (
        <Section>
          <Line
            label="Проверить новые права"
            icon="lock-keyhole"
            detail={"После перемещения · " + data.exposures.length}
            press={() => open({ page: "settings" })}
            last
          />
        </Section>
      )}
      {!total && (
        <View style={{ gap: 10, paddingTop: 9 }}>
          <View
            style={{
              width: 42,
              height: 42,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: c.limeSoft,
              borderRadius: 13,
            }}
          >
            <Icon name="users" color={c.accent} size={23} />
          </View>
          <Heading big>С чего начнём?</Heading>
          <Hint>
            Выдели фрагмент заметки и нажми «Агент» или дай поручение здесь. В диалоге будут видны действия и
            запросы на подтверждение.
          </Hint>
        </View>
      )}
      <View style={{ gap: 9 }}>
        <Button primary icon="square-pen" label="Новое поручение" testID="agent-create" press={start} />
        <Section>
          <Line
            label="Сообщить о проблеме"
            icon="circle-alert"
            testID="agent-complaint"
            press={() => open({ page: "support" })}
            last={!!total}
          />
          {!total && (
            <Line
              label="Настроить агентов"
              detail="ChatGPT, права и инструкции"
              icon="settings2"
              press={() => open({ page: "settings" })}
              last
            />
          )}
        </Section>
      </View>
      {!!total && (
        <Section title="Диалоги" plain>
          {total > 1 && (
            <Field
              testID="agent-thread-search"
              label="Найти диалог"
              placeholder="Название, заметка или аккаунт"
              maxLength={160}
              value={query}
              onChangeText={search}
            />
          )}
          <View style={s.wrap}>
            <Button label="Все" selected={filter === "all"} press={() => set("all")} />
            <Button label="Активные" selected={filter === "active"} press={() => set("active")} />
            <Button label="Решения" selected={filter === "waiting"} press={() => set("waiting")} />
          </View>
          {list.length ? (
            <Section>
              {list.map((thread, i) => (
                <ThreadRow
                  key={thread.id}
                  thread={thread}
                  ticket={data.tickets.find((t) => t.id === thread.ticket)}
                  last={i === list.length - 1}
                  press={() => open({ page: "chat", id: thread.id })}
                />
              ))}
            </Section>
          ) : (
            <Hint>Нет диалогов по этому фильтру.</Hint>
          )}
          {data.moreThreads && <Button quiet label="Загрузить ещё" press={more} />}
        </Section>
      )}
    </ScrollView>
  );
}
export function AgentPanel({ colors, ...props }: Host & { colors: AppColors }) {
  return (
    <AgentPalette.Provider value={colors}>
      <Panel {...props} />
    </AgentPalette.Provider>
  );
}
function Panel({ agents, notes, openNote }: Host) {
  const c = usePalette();
  const desktop = useDesktop();
  const initial = agents.panel!;
  const [page, setPage] = useState<Page>({ page: initial.view });
  const [data, setData] = useState<AgentSnapshot>();
  const [previousThreads, extend] = useState<AgentThread[]>([]);
  const [criteria, setCriteria] = useState<ThreadFilter>({ filter: "all", query: "" });
  const list = page.page === "threads" ? criteria : undefined;
  const [previousEvents, more] = useState<AgentEvent[]>([]);
  const [earlier, hasEarlier] = useState(true);
  const [older, hasOlder] = useState(true);
  const [message, setMessage] = useState("");
  const [reply, setReply] = useState("");
  const [requestId, renew] = useState(uuid);
  const [error, setError] = useState("");
  const [unavailable, disconnected] = useState(false);
  const [busy, working] = useState(false);
  const [profileId, choose] = useState("");
  const [runtimeId, connect] = useState("");
  const [deviceId, selectDevice] = useState("");
  const [attach, include] = useState(true);
  const [inspect, inspectInfo] = useState(false);
  const [info, setInfo] = useState<Diagnostic>();
  const lock = useRef(false);
  const selected = page.page === "chat" ? page.id : undefined;
  const current = useRef(0);
  const updateList = useCallback((next: ThreadFilter) => {
    extend([]);
    hasOlder(true);
    setCriteria(next);
  }, []);
  const returnTo = useRef<Page | undefined>(undefined);
  const go = (next: Page) => {
    if (Platform.OS === "ios" && page.page !== next.page) Keyboard.dismiss();
    if (next.page === "settings" && (page.page === "new" || page.page === "support")) returnTo.current = page;
    if (next.page === "threads") returnTo.current = undefined;
    setError("");
    setPage(next);
    if (next.page === "chat" || next.page === "threads") {
      more([]);
      hasEarlier(true);
      setReply("");
      renew(uuid());
    }
    if (next.page === "support" && page.page !== "settings") {
      setMessage("");
      include(true);
      setInfo(undefined);
      inspectInfo(false);
      choose("");
      connect("");
      renew(uuid());
    }
    if (next.page !== "chat") agents.setAnchor(next.page === "new" && !next.preview ? initial.source : undefined);
  };
  const previous: Page | undefined =
    page.page === "threads" ? undefined
    : page.page === "settings" && returnTo.current ? returnTo.current
    : ["profile", "global", "connect", "mcp"].includes(page.page) ? { page: "settings" }
    : { page: "threads" };
  const back = () => {
    if (!previous) return agents.close();
    go(previous);
    if (page.page === "settings") returnTo.current = undefined;
  };
  const load = useCallback(async () => {
    const seq = ++current.current;
    try {
      const result = await agents.send<AgentSnapshot>("snapshot", { selected, list });
      if (seq !== current.current) return;
      setData(result);
      disconnected(false);
      if (selected) agents.setAnchor(result.threads.find((t) => t.id === selected)?.source);
    } catch {
      if (seq === current.current) disconnected(true);
    }
  }, [agents.send, selected, list]);
  const active = data?.threads.some((t) => inProgress(t.status));
  useEffect(() => {
    if (!agents.online) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await load();
      if (live) timer = setTimeout(() => void poll(), active ? 1700 : selected ? 5200 : 11000);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
      current.current++;
    };
  }, [agents.online, load, active, !!selected]);
  useEffect(() => {
    if (page.page === "support" && !info) void agents.diagnostic().then(setInfo);
  }, [page.page, !!info]);
  const run = (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    working(true);
    setError("");
    void work()
      .catch((e) => setError(e instanceof Error ? e.message : "Не удалось выполнить действие."))
      .finally(() => {
        lock.current = false;
        working(false);
      });
  };
  const action = (operation: string, value: unknown) =>
    run(async () => {
      await agents.send(operation, value);
      agents.wake();
      await load();
      void agents.sync().catch(() => {});
    });
  const start = (id = "", preview = false) => {
    choose(id);
    connect("");
    selectDevice("");
    setMessage("");
    renew(uuid());
    go({ page: "new", preview });
  };
  const view = data ?? empty;
  // Keep the immediate return destination mounted during interactive dismissal.
  // Both layers share the one request, draft and action state above.
  const renderPage = (page: Page) => {
    const thread = page.page === "chat" && view.threads.find((t) => t.id === page.id);
    const profile = thread && view.profiles.find((p) => p.id === thread.profile);
    const support = page.page === "support";
    const preview = page.page === "new" && page.preview;
    const profiles = view.profiles.filter(
      (p) =>
        p.channel === (support ? "support" : "agent") &&
        visible(p) &&
        (!preview || !p.once) &&
        (!p.once || !view.usedProfiles?.includes(p.id)),
    );
    const agent = profiles.find((p) => p.id === profileId) ?? profiles[0];
    const ready = view.runtimes.filter((r) => r.status === "ready");
    const session =
      agent?.runtime || (runtimeId === "queue" ? null : runtimeId || (ready.length === 1 ? ready[0].id : null));
    const account = view.runtimes.find((r) => r.id === session);
    const devices = view.devices.filter((d) =>
      agent?.devices.some((g) => g.device === d.id && d.actions.some((a) => g.actions[a] !== "deny")),
    );
    const device = devices.find((d) => d.id === (deviceId || agents.device));
    const running = !!thread && inProgress(thread.status);
    const canReply =
      thread &&
      thread.channel !== "mcp" &&
      !running &&
      thread.status !== "stopped" &&
      profile &&
      !profile.once &&
      profile.version === thread.version &&
      visible(profile);
    const canStart = support ? !session || account?.status === "ready" : !!agent && account?.status === "ready";
    const input = (continued: boolean) => {
      const value = continued ? reply : message;
      return (
        <Composer
          value={value}
          change={(v) => {
            (continued ? setReply : setMessage)(v);
            renew(uuid());
          }}
          busy={busy}
          disabled={!agents.online || (!continued && !canStart)}
          placeholder={
            continued
              ? "Продолжить диалог"
              : preview
                ? "Введи пример поручения"
                : support
                  ? "Что произошло и чего ты ожидал?"
                  : "Что сделать?"
          }
          send={() =>
            run(async () => {
              const source =
                !continued && !support && !preview && initial.source
                  ? await agents.prepare(initial.source)
                  : undefined;
              const task = await agents.send<AgentThread>("send", {
                requestId,
                text: value.trim(),
                ...(continued
                  ? { thread: selected }
                  : {
                      profile: agent?.id,
                      version: agent?.version,
                      source,
                      device: support || preview ? undefined : device?.id,
                      preview: preview || undefined,
                      runtime: session || undefined,
                      support,
                      diagnostic: support && attach ? info : undefined,
                    }),
              });
              if (!continued) setMessage("");
              setReply("");
              renew(uuid());
              Keyboard.dismiss();
              agents.wake();
              if (selected === task.id) await load();
              else go({ page: "chat", id: task.id });
            })
          }
        />
      );
    };
    const busyLoading = agents.online && !data && !unavailable;
    const errorLabel = error || (unavailable ? "Нет связи с сервером агентов." : "");
    const records = [...view.threads, ...previousThreads.filter((t) => !view.threads.some((r) => r.id === t.id))];
    const history = previousEvents.filter((e) => e.id < (view.events[0]?.id ?? Infinity)).concat(view.events);
    // The native root already follows the keyboard. A second inset here moves
    // the composer twice when focus transfers from the editor to the panel.
    return (
      <View
        testID="agent-panel"
        style={[s.fill, { backgroundColor: c.background, borderLeftWidth: desktop ? 1 : 0, borderColor: c.line }]}
      >
        <View
          style={[
            s.inline,
            { minHeight: desktop ? 49 : 56, paddingHorizontal: 10, borderBottomWidth: 1, borderColor: c.line },
          ]}
        >
          {page.page !== "threads" && (
            <IconButton name="arrow-left" label="Назад к агентам" colors={c} testID="agent-back" onPress={back} />
          )}
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            style={{
              flex: 1,
              paddingLeft: page.page === "threads" ? 7 : 0,
              color: c.text,
              fontWeight: "600",
              fontSize: desktop ? 16 : 18,
            }}
          >
            {thread ? thread.title : preview ? "Проверка инструкций" : titles[page.page]}
          </Text>
          {page.page === "threads" && (
            <IconButton
              name="settings2"
              label="Настройки агентов"
              colors={c}
              onPress={() => go({ page: "settings" })}
              testID="agent-settings"
            />
          )}
          <IconButton name="x" label="Закрыть агентов" colors={c} onPress={agents.close} testID="agent-close" />
        </View>
        {!!errorLabel && (
          <View style={[s.inline, { padding: 11, backgroundColor: c.urgent }]}>
            <View style={s.fill}>
              <Hint alert>{errorLabel}</Hint>
            </View>
            <Button
              quiet
              label={unavailable ? "Повторить" : "Закрыть"}
              press={() => {
                setError("");
                if (unavailable) void load();
              }}
            />
          </View>
        )}
        {!agents.online && (
          <View style={{ padding: 15, backgroundColor: c.tool }}>
            <Hint>Для отправки поручений и изменения настроек нужен вход в Doompile.</Hint>
          </View>
        )}
        {busyLoading ? (
          <ActivityIndicator style={s.fill} color={c.accent} />
        ) : page.page === "threads" ? (
          <ThreadList
            data={{ ...view, threads: records, moreThreads: view.moreThreads && older }}
            criteria={criteria}
            update={updateList}
            open={go}
            start={() => start()}
            more={() =>
              run(async () => {
                const seq = current.current;
                const batch = await agents.send<AgentThread[]>("threads", {
                  offset: records.length,
                  list: criteria,
                });
                if (seq !== current.current) return;
                extend([...previousThreads, ...batch.filter((t) => !records.some((r) => r.id === t.id))]);
                hasOlder(batch.length === 60);
              })
            }
          />
        ) : page.page === "chat" ? (
          thread && selected === view.selected ? (
            <>
              <Timeline
                key={thread.id}
                thread={thread}
                account={view.runtimes.find((r) => r.id === thread.runtime)}
                ticket={view.tickets.find((t) => t.id === thread.ticket)}
                notes={notes}
                open={openNote}
                log={history}
                busy={busy}
                stop={() => action("stop", thread.id)}
                decide={(id, accept) => action("decision", { id, accept })}
                undo={(id) => action("undo", id)}
                more={view.moreEvents && earlier}
                older={() =>
                  run(async () => {
                    const items = await agents.send<AgentEvent[]>("older", {
                      id: thread.id,
                      before: history[0]?.id,
                    });
                    more([...items, ...previousEvents]);
                    hasEarlier(items.length === 60);
                  })
                }
              />
              {canReply
                ? input(true)
                : !running &&
                  thread.channel !== "mcp" && (
                    <View style={s.inset}>
                      <Button label="Новое поручение" icon="plus" press={() => start()} />
                    </View>
                  )}
            </>
          ) : (
            <ActivityIndicator style={s.fill} color={c.accent} />
          )
        ) : page.page === "new" || page.page === "support" ? (
          <>
            <ScrollView style={s.fill} keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
              {preview && (
                <Hint>
                  В этом диалоге агент получает твой пример и сохранённые инструкции. Заметки, сервисы и управление
                  устройствами отключены.
                </Hint>
              )}
              {!support && !preview && initial.source && (
                <>
                  <Selection source={initial.source} notes={notes} />
                  <View style={s.wrap}>
                    {["Делай", "Перепиши короче", "Выдели задачи"].map((v) => (
                      <Button key={v} label={v} press={() => setMessage(v)} />
                    ))}
                  </View>
                </>
              )}
              {support && (
                <>
                  <Hint>
                    Обращение получит закрытая очередь исправлений Doompile. Не указывай пароли и личные данные. За
                    статусом можно следить в диалоге.
                  </Hint>
                  <Section>
                    <Line
                      label="Приложить диагностику"
                      icon="monitor"
                      selected={attach}
                      testID="agent-diagnostic"
                      press={() => include(!attach)}
                      detail={
                        attach
                          ? "Версия, устройство и синхронизация. Без текста заметок."
                          : "Только текст обращения"
                      }
                      last
                    />
                    {attach && info && (
                      <View style={[s.inset, { paddingTop: 0 }]}>
                        <Hint selectable>{diagnosticSummary(info)}</Hint>
                        {!!info.recent.length && (
                          <Button
                            quiet
                            label={inspect ? "Свернуть события" : "Проверить события · " + info.recent.length}
                            testID="agent-check-events"
                            press={() => inspectInfo(!inspect)}
                          />
                        )}
                        {inspect &&
                          info.recent.map((event, i) => (
                            <Hint key={i}>{event.secondsAgo + " с назад · " + diagnosticLabels[event.name]}</Hint>
                          ))}
                      </View>
                    )}
                  </Section>
                </>
              )}
              {!!profiles.length && (
                <Section title="Кому поручить">
                  {profiles.map((p, i) => (
                    <Line
                      key={p.id}
                      icon="users"
                      label={p.name}
                      selected={p === agent}
                      last={i === profiles.length - 1}
                      detail={
                        preview
                          ? "Только ответ на пример"
                          : support
                            ? p.runtime
                              ? "С разбором Codex"
                              : "Выбрать способ разбора"
                            : p.rules.length
                              ? "Правил доступа · " + p.rules.length
                              : "Без доступа к библиотеке"
                      }
                      press={() => {
                        choose(p.id);
                        connect("");
                        selectDevice("");
                      }}
                    />
                  ))}
                </Section>
              )}
              {!support && !agent && (
                <Section plain title="Первое поручение">
                  <Hint>
                    Подключи аккаунт ChatGPT и создай профиль помощника. Для работы с выделением можно оставить
                    библиотеку закрытой.
                  </Hint>
                </Section>
              )}
              {!!view.runtimes.length && (
                <Section title={support ? "Разбор обращения в Codex" : "Подключение"}>
                  {support && !agent?.runtime && (
                    <Line label="Только очередь исправлений" selected={!session} press={() => connect("queue")} />
                  )}
                  {view.runtimes
                    .filter((r) => !agent?.runtime || agent.runtime === r.id)
                    .map((r) => (
                      <Line
                        label={r.name}
                        key={r.id}
                        icon="user"
                        selected={r.id === session}
                        detail={connectionState(r)}
                        press={() => connect(r.id)}
                      />
                    ))}
                </Section>
              )}
              {!preview && !!devices.length && (
                <Section title="Управлять устройством">
                  <Line label="Без управления" selected={!device} press={() => selectDevice("none")} />
                  {devices.map((d) => (
                    <Line
                      key={d.id}
                      icon="monitor"
                      label={d.name + (d.id === agents.device ? " · это устройство" : "")}
                      selected={d === device}
                      detail={Date.now() - d.seen > 120000 ? "Давно не в сети" : undefined}
                      press={() => selectDevice(d.id)}
                    />
                  ))}
                </Section>
              )}
              {!preview && !!agent?.services.some((g) => g.mode !== "deny") && (
                <Hint>
                  {"Разрешённые сервисы · " +
                    agent.services
                      .filter((g) => g.mode !== "deny")
                      .map((g) => account?.services.find((r) => r.id === g.name)?.name ?? g.name)
                      .join(", ")}
                </Hint>
              )}
              <View style={s.inline}>
                <Button
                  icon="settings2"
                  label="Настроить агентов"
                  press={() => go({ page: "settings" })}
                  disabled={!agents.online}
                  testID="agent-setup"
                />
              </View>
            </ScrollView>
            {input(false)}
          </>
        ) : (
          <ScrollView
            key={page.page}
            style={s.fill}
            contentContainerStyle={s.body}
            keyboardShouldPersistTaps="handled"
          >
            <AgentSettings
              agents={agents}
              data={view}
              notes={notes}
              state={page}
              open={go}
              run={run}
              refresh={load}
              busy={busy}
              start={start}
            />
          </ScrollView>
        )}
      </View>
    );
  };
  if (Platform.OS !== "ios") return renderPage(page);
  return (previous ? [previous, page] : [page]).map((route) => (
    <BackLayer key={route.page} covered={route !== page} disabled={busy} background={c.background} onBack={back}>
      {renderPage(route)}
    </BackLayer>
  ));
}
