import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, Platform, ScrollView, Text, View } from "react-native";
import { currentAccess, levelTitle } from "./agent-policy";
import { AgentSettings, profileKinds, type Manage } from "./AgentSettings";
import { BackLayer } from "./BackLayer";
import { ThreadRow, Timeline } from "./AgentTimeline";
import { AgentPalette, Button, Field, Hint, Line, Section, s, usePalette } from "./AgentUI";
import {
  availableProfiles,
  providerNames,
  diagnosticLabels,
  type AgentLogin,
  type AgentRuntime,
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
import { Composer } from "./AgentComposer";
import { AgentAvatar, quotaRows } from "./AgentIdentity";
import { IconButton, useDesktop } from "./Ui";
import type { AppColors } from "./theme";
import type { NoteSummary } from "./types";
type Page =
  | Manage
  | { page: "threads" }
  | { page: "history" }
  | { page: "new"; preview?: boolean; capture?: boolean }
  | { page: "support"; develop?: boolean }
  | { page: "chat"; id: string };
const titles = {
  threads: "Void",
  history: "Все чаты",
  new: "Новый чат",
  support: "Сообщить о проблеме",
  settings: "Настройки агента",
  connect: "Провайдеры",
  identity: "Имя и аватар",
  access: "Доступ",
  global: "Инструкции",
  profile: "Доступ",
  mcp: "Другие клиенты",
  chat: "Чат",
};
type Host = {
  agents: AgentControls;
  notes: NoteSummary[];
  currentNote?: NoteSummary;
  openNote: (id: string) => void;
};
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
function Recent({
  data,
  open,
  ready,
  enabled,
  online,
}: {
  data: AgentSnapshot;
  open: (page: Page) => void;
  ready: boolean;
  enabled: boolean;
  online: boolean;
}) {
  const c = usePalette(),
    desktop = useDesktop();
  const active = data.threads.filter((t) => inProgress(t.status));
  const recent = data.threads.filter((t) => !inProgress(t.status));
  const identity = data.identity;
  const rows = (threads: AgentThread[]) =>
    threads.map((thread, i) => (
      <ThreadRow
        thread={thread}
        key={thread.id}
        ticket={data.tickets.find((t) => t.id === thread.ticket)}
        last={i === threads.length - 1}
        press={() => open({ page: "chat", id: thread.id })}
      />
    ));
  return (
    <ScrollView
      style={s.fill}
      testID="agent-recents"
      contentContainerStyle={{
        flexGrow: 1,
        paddingHorizontal: desktop ? 16 : 21,
        paddingTop: 20,
        paddingBottom: 10,
        gap: 12,
      }}
      keyboardShouldPersistTaps="handled"
    >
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
      <View style={{ flexGrow: 1, flexShrink: 0, justifyContent: "center", alignItems: "center", gap: 12 }}>
        {(!ready || !data.threads.length) && (
          <View style={{ alignItems: "center", gap: 12, maxWidth: 305, paddingVertical: 14 }}>
            <AgentAvatar identity={identity} size={desktop ? 78 : 94} />
            <Text
              style={{ color: c.text, fontSize: desktop ? 19 : 22, fontWeight: "600", textAlign: "center" }}
            >
              {ready ? "С чего начнём?" : (identity?.name ?? "Void")}
            </Text>
            <Text
              style={{ color: c.muted, fontSize: desktop ? 14 : 15, lineHeight: 21, textAlign: "center" }}
            >
              {ready
                ? "Напиши задачу или выдели фрагмент в заметке. Через @ можно добавить контекст."
                : enabled
                  ? "Подключи Codex или Claude Code. Сообщение можно набрать уже сейчас."
                  : online
                    ? "Провайдеры пока недоступны на этом сервере. Можно отправить обращение."
                    : "После входа в Doompile можно подключить провайдера."}
            </Text>
            {!ready && enabled && (
              <Button
                primary
                icon="plus"
                label="Подключить провайдера"
                testID="agent-onboard"
                press={() => open({ page: "connect" })}
              />
            )}
            {!ready && (
              <Button
                quiet
                icon="circle-alert"
                label="Сообщить о проблеме"
                testID="agent-complaint"
                press={() => open({ page: "support" })}
              />
            )}
          </View>
        )}
      </View>
      {!!active.length && (
        <View style={{ gap: 3 }}>
          <Text style={{ fontWeight: "600", fontSize: 14, color: c.muted }}>В работе · {active.length}</Text>
          {rows(active.slice(0, 4))}
        </View>
      )}
      {!!recent.length && (
        <View>
          <View style={[s.inline, { justifyContent: "space-between" }]}>
            <Text style={{ fontWeight: "600", fontSize: 14, color: c.muted }}>Недавние</Text>
            <Button label="Все чаты" icon="chevron-right" quiet press={() => open({ page: "history" })} />
          </View>
          {rows(recent.slice(0, Math.max(2, 5 - active.length)))}
        </View>
      )}
    </ScrollView>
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
  more,
}: {
  data: AgentSnapshot;
  criteria: ThreadFilter;
  update: (next: ThreadFilter) => void;
  open: (p: Page) => void;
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
      {!!total && (
        <Section title="Диалоги" plain>
          {total > 1 && (
            <Field
              testID="agent-thread-search"
              label="Найти диалог"
              placeholder="Название, заметка или подписка"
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
function Panel({ agents, notes, currentNote, openNote }: Host) {
  const c = usePalette();
  const desktop = useDesktop();
  const initial = agents.panel!;
  const [pages, setPages] = useState<Page[]>(() =>
    // A settings deep link returns to the screen that opened the panel.
    // An annotation can also go back to the list of conversations.
    initial.view === "new"
      ? [{ page: "threads" }, { page: "new", capture: !!initial.source }]
      : [{ page: initial.view }],
  );
  const page = pages[pages.length - 1];
  const previous = pages[pages.length - 2] as Page | undefined;
  const [login, setLogin] = useState<AgentLogin>();
  const [data, setData] = useState<AgentSnapshot>();
  const [previousThreads, extend] = useState<AgentThread[]>([]);
  const [criteria, setCriteria] = useState<ThreadFilter>({ filter: "all", query: "" });
  const list = page.page === "history" ? criteria : undefined;
  const [previousEvents, more] = useState<AgentEvent[]>([]);
  const [earlier, hasEarlier] = useState(true);
  const [older, hasOlder] = useState(true);
  const [error, setError] = useState("");
  const [unavailable, disconnected] = useState(false);
  const [busy, working] = useState(false);
  const [runtimeId, connect] = useState("");
  const [panelHeight, measurePanel] = useState(0);
  const [attach, include] = useState(true);
  const [inspect, inspectInfo] = useState(false);
  const [info, setInfo] = useState<Diagnostic>();
  const lock = useRef(false);
  const selected =
    page.page === "chat"
      ? page.id
      : page.page === "access" && previous?.page === "chat"
        ? previous.id
        : undefined;
  const current = useRef(0);
  const updateList = useCallback((next: ThreadFilter) => {
    extend([]);
    hasOlder(true);
    setCriteria(next);
  }, []);
  const navigate = (next: Page[]) => {
    const destination = next[next.length - 1];
    if (Platform.OS === "ios" && page.page !== destination.page) Keyboard.dismiss();
    setError("");
    setPages(next);
    if (destination.page === "chat" || destination.page === "threads") {
      more([]);
      hasEarlier(true);
    }
    if (destination.page !== "chat")
      agents.setAnchor(
        next.some((p) => p.page === "new" && p.capture) &&
          !agents.drafts.current.get("selection:" + initial.key)?.dropSelection
          ? initial.source
          : undefined,
      );
  };
  const go = (next: Page) => {
    if (next.page === "support") {
      include(!next.develop);
      setInfo(undefined);
      inspectInfo(false);
      connect(
        next.develop
          ? ((
              data?.runtimes.find((r) => r.id === agents.subscription?.id && r.target === "primary") ??
              data?.runtimes.find((r) => r.target === "primary" && r.status === "ready")
            )?.id ?? "")
          : "",
      );
    }
    if (next.page === "threads") navigate([next]);
    else if (next.page === "chat") navigate([{ page: "threads" }, next]);
    else if (next.page === "new") navigate([{ page: "threads" }, next]);
    else navigate([...pages, next]);
  };
  const back = () => (previous ? navigate(pages.slice(0, -1)) : agents.close());
  const pickRuntime = (id: string) => {
    connect(id);
    if (id && id !== "off") agents.chooseSubscription(id);
  };
  const saved = () => back();
  const load = useCallback(async () => {
    const seq = ++current.current;
    try {
      const result = await agents.send<AgentSnapshot>("snapshot", { selected, list });
      if (seq !== current.current) return;
      setData(result);
      agents.summarize(result);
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
  // A device login can finish while the owner is in another screen or after
  // reopening the panel. Keep its one-time code only in memory.
  const pending =
    data?.canConnect && agents.online
      ? data.runtimes
          .filter((r) => r.status === "login" || r.scanning)
          .map((r) => r.id)
          .join(",")
      : "";
  useEffect(() => {
    if (!pending) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      let changed = false;
      for (const id of pending.split(",")) {
        if (!live) return;
        try {
          const account = await agents.send<AgentRuntime>("status", id);
          if (account.status !== "login") changed = true;
        } catch {
          /* Retry on the next poll. The account page also offers a manual refresh. */
        }
      }
      if (live && changed) await load();
      if (live) timer = setTimeout(() => void poll(), 2500);
    };
    timer = setTimeout(() => void poll(), 1800);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [pending, agents.send, load]);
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
  const start = (runtime = "", preview = false) => {
    if (runtime) pickRuntime(runtime);
    if (preview) {
      go({ page: "new", preview: true });
      return;
    }
    const i = pages.reduce((idx, p, n) => (p.page === "new" || p.page === "threads" ? n : idx), -1);
    navigate(i < 0 ? [{ page: "threads" }] : pages.slice(0, i + 1));
  };
  const connected = login?.id && data?.runtimes.find((r) => r.id === login.id && r.status === "ready");
  useEffect(() => {
    if (page.page === "connect" && connected && !busy) {
      setLogin(undefined);
      pickRuntime(connected.id);
      go({ page: "access", setup: connected.id });
    }
  }, [page.page, !!connected, busy]);
  const view = data ?? empty;
  const renderPage = (page: Page) => {
    const thread = page.page === "chat" ? view.threads.find((t) => t.id === page.id) : undefined;
    const profile = thread && view.profiles.find((p) => p.id === thread.profile);
    const support = page.page === "support";
    const develop = page.page === "support" && page.develop;
    const preview = page.page === "new" && page.preview;
    const ready = view.canConnect
      ? view.runtimes.filter(
          (r) =>
            r.status === "ready" &&
            (!develop || r.target === "primary") &&
            (!preview ||
              availableProfiles(view.profiles, view.usedProfiles, "agent", r.id).some((p) => !p.once)),
        )
      : [];
    const preferred = runtimeId && runtimeId !== "off" ? runtimeId : agents.subscription?.id;
    const account = thread
      ? view.runtimes.find((r) => r.id === thread.runtime)
      : support && runtimeId === "off"
        ? undefined
        : (ready.find((r) => r.id === preferred) ?? ready[0]);
    const session = account?.id;
    const agent = thread
      ? profile
      : support
        ? undefined
        : currentAccess(view.profiles, view.usedProfiles, session);
    const needsAccess = !support && !preview && !!session && !agent?.workspace;
    const reviewAccess = () =>
      go({ page: "access", runtime: session, ...(!agent && session ? { setup: session } : {}) });
    const running = !!thread && inProgress(thread.status);
    const canReply =
      thread &&
      thread.channel !== "mcp" &&
      !running &&
      thread.status !== "stopped" &&
      profile &&
      !profile.once &&
      (profile.version === thread.version || !!profile.workspace) &&
      visible(profile);
    const canStart = support ? !develop || !!session : !!account && !!agent;
    const context = thread ? thread.channel === "agent" && !thread.preview : !support && !preview;
    const draftKey = thread
      ? "reply:" + thread.id
      : support
        ? develop
          ? "develop"
          : "support"
        : preview
          ? "preview"
          : page.page === "new"
            ? (page.capture ? "selection:" : "empty:") + initial.key
            : "new";
    const scope = agent ? levelTitle(agent) : "Выбрать доступ";
    const input = (continued: boolean) => (
      <Composer
        key={draftKey}
        draftKey={draftKey}
        panelHeight={panelHeight}
        agents={agents}
        notes={notes}
        currentNote={currentNote}
        source={page.page === "new" && page.capture ? initial.source : undefined}
        context={context}
        suggest={!continued && !!agent?.workspace && (page.page === "new" || !view.threads.length)}
        account={account}
        profile={agent}
        busy={busy}
        run={run}
        disabled={
          !agents.online || (context && !!agent?.workspace && !agents.device) || (!continued && !canStart)
        }
        placeholder={
          continued
            ? "Продолжить чат"
            : preview
              ? "Введи пример задачи"
              : develop
                ? "Что доработать в Doompile?"
                : support
                  ? "Что произошло?"
                  : "Написать " + agents.identity.name + "…"
        }
        actions={
          !continued && !support && !preview ? (
            <>
              <Line
                label="Сообщить о проблеме"
                icon="circle-alert"
                testID={ready.length ? "agent-complaint" : "agent-menu-complaint"}
                press={() => go({ page: "support" })}
                last={!ready.some((r) => r.target === "primary")}
              />
              {view.primary && ready.some((r) => r.target === "primary") && (
                <Line
                  label="Доработка Doompile"
                  icon="code2"
                  testID="agent-develop"
                  press={() => go({ page: "support", develop: true })}
                  last
                />
              )}
            </>
          ) : undefined
        }
        subscriptions={
          continued || (!support && !view.canConnect) ? undefined : (
            <>
              {support && !develop && (
                <Line
                  label="Без разбора"
                  detail="Только отправить в очередь"
                  icon="inbox"
                  selected={!account}
                  press={() => connect("off")}
                />
              )}
              {ready.map((r, i) => (
                <Line
                  key={r.id}
                  label={r.name}
                  selected={r.id === session}
                  testID={"agent-select-" + r.id}
                  detail={[
                    providerNames[r.provider ?? "codex"],
                    r.target === "primary" ? "Сервер" : "Контейнер",
                    ...quotaRows(agents.subscriptions.find((s) => r.id === s.id)?.quota ?? r.quota).map(
                      (w) => w.title + " · " + w.left + "%",
                    ),
                  ].join(" · ")}
                  icon={r.target === "primary" ? "monitor" : "user"}
                  press={() => pickRuntime(r.id)}
                  last={i === ready.length - 1 && !view.canConnect}
                />
              ))}
              {view.canConnect && (
                <Line
                  label="Провайдеры"
                  icon="settings2"
                  testID="agent-provider-settings"
                  press={() => go({ page: "connect" })}
                  last
                />
              )}
            </>
          )
        }
        setup={!support && !ready.length && view.canConnect ? () => go({ page: "connect" }) : undefined}
        scope={scope}
        access={context && !!account ? reviewAccess : undefined}
        onSend={async (draft, refs, anchor, screen) => {
          const source = anchor ? await agents.prepare(anchor) : undefined;
          const state =
            refs.some((r) => r.kind === "note" || r.kind === "person") ||
            screen?.note ||
            screen?.page === "daily" ||
            screen?.page === "tasks"
              ? await agents.sync()
              : undefined;
          if (screen?.note && state?.status !== "saved")
            throw Error("Дождись сохранения заметки или открепи вкладку.");
          const references = refs.map(({ id, kind, label, revision }) => {
            if (kind === "bb") return { id, kind, label, revision };
            if (kind === "file") return { id, kind };
            const note = state?.notes.find((n) => n.id === id);
            if (!note?.revision || state?.status !== "saved")
              throw Error("Дождись сохранения заметки или открепи её.");
            return { kind, id, revision: note.revision };
          });
          const local =
            context && (!continued || agent?.workspace || thread?.device === agents.device) && agents.device
              ? agents.device
              : undefined;
          if (screen && !local) throw Error("Подключаю окно приложения. Попробуй ещё раз.");
          const { latest, ...task } = await agents.send<AgentThread & { latest?: AgentEvent[] }>("send", {
            requestId: draft.requestId,
            text: draft.value.trim(),
            references: references.length ? references : undefined,
            ...(local && { device: local, registration: agents.registration }),
            view: screen,
            ...(continued
              ? { thread: thread?.id, version: agent?.version }
              : {
                  profile: agent?.id,
                  version: agent?.version,
                  source,
                  preview: preview || undefined,
                  runtime: session || undefined,
                  support,
                  develop: develop || undefined,
                  diagnostic: support && attach ? info : undefined,
                }),
          });
          Keyboard.dismiss();
          agents.wake();
          if (latest?.length) {
            const first = latest[0].id;
            setData(
              (old) =>
                old && {
                  ...old,
                  selected: task.id,
                  threads: [task, ...old.threads.filter((t) => t.id !== task.id)],
                  events:
                    old.selected === task.id
                      ? [...old.events.filter((e) => e.id < first), ...latest]
                      : latest,
                  moreEvents: old.selected === task.id && old.moreEvents,
                },
            );
          }
          if (selected === task.id) await load();
          else go({ page: "chat", id: task.id });
        }}
      />
    );
    const onboarding = needsAccess && (
      <View style={{ paddingHorizontal: desktop ? 14 : 16, paddingBottom: 6 }}>
        <Section>
          <Line
            icon="lock-keyhole"
            label={agent ? "Проверить доступ" : "Выбрать доступ"}
            detail={
              agent
                ? "Перенеси текущие права в общие настройки агента."
                : "Выбери, что агент сможет делать в приложении."
            }
            testID="agent-review-access"
            press={reviewAccess}
            last
          />
        </Section>
      </View>
    );
    const busyLoading = agents.online && !data && !unavailable;
    const errorLabel = error || (unavailable ? "Нет связи с сервером агентов." : "");
    const records = [
      ...view.threads,
      ...previousThreads.filter((t) => !view.threads.some((r) => r.id === t.id)),
    ];
    const history = previousEvents.filter((e) => e.id < (view.events[0]?.id ?? Infinity)).concat(view.events);
    // The native root already follows the keyboard. A second inset here moves
    // the composer twice when focus transfers from the editor to the panel.
    return (
      <View
        testID="agent-panel"
        onLayout={(e) => measurePanel(e.nativeEvent.layout.height)}
        style={[
          s.fill,
          { backgroundColor: c.background, borderLeftWidth: desktop ? 1 : 0, borderColor: c.line },
        ]}
      >
        <View
          style={[
            s.inline,
            {
              minHeight: desktop ? 49 : 56,
              paddingHorizontal: 10,
              borderBottomWidth: 1,
              borderColor: c.line,
            },
          ]}
        >
          {page.page !== "threads" && (
            <IconButton name="arrow-left" label="Назад" colors={c} testID="agent-back" onPress={back} />
          )}
          {page.page === "threads" && (
            <AgentAvatar identity={view.identity ?? agents.identity} size={desktop ? 31 : 36} />
          )}
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            style={{
              flex: 1,
              paddingLeft: 0,
              color: c.text,
              fontWeight: "600",
              fontSize: desktop ? 16 : 18,
            }}
          >
            {page.page === "threads"
              ? agents.identity.name
              : develop
                ? "Доработка Doompile"
                : thread
                  ? thread.title
                  : preview
                    ? "Проверка инструкций"
                    : page.page === "profile"
                      ? profileKinds[page.profile.channel]
                      : titles[page.page]}
          </Text>
          {page.page === "threads" && (
            <>
              <IconButton
                name="history"
                label="Все чаты"
                colors={c}
                testID="agent-history"
                onPress={() => go({ page: "history" })}
              />
              <IconButton
                name="settings2"
                label="Настройки агента"
                colors={c}
                testID="agent-settings"
                onPress={() => go({ page: "settings" })}
              />
            </>
          )}
          {(page.page === "threads" || page.page === "chat" || page.page === "history") && (
            <IconButton
              name="square-pen"
              label="Новый чат"
              testID="agent-create"
              colors={c}
              onPress={() => go({ page: "new" })}
            />
          )}
          <IconButton name="x" label="Закрыть чат" colors={c} onPress={agents.close} testID="agent-close" />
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
          <>
            <Recent
              data={view}
              open={go}
              ready={!!ready.length}
              enabled={view.canConnect}
              online={agents.online}
            />
            {onboarding}
            {input(false)}
          </>
        ) : page.page === "history" ? (
          <ThreadList
            data={{ ...view, threads: records, moreThreads: view.moreThreads && older }}
            criteria={criteria}
            update={updateList}
            open={go}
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
                answer={(id, text) => action("answer", { id, text })}
                identity={view.identity ?? agents.identity}
                origin={agents.origin}
                send={agents.send}
                review={(event) => {
                  if (event.scope === "screen") {
                    const cursor = agents.workspace.read();
                    if (!cursor || thread.device !== agents.device) {
                      setError("Открой этот чат там, где ты начал задачу.");
                      return;
                    }
                    action("answer", { id: event.id, view: cursor, device: agents.device });
                  } else
                    go({
                      page: "access",
                      request: event,
                      profileId: thread.profile,
                      runtime: thread.runtime ?? undefined,
                    });
                }}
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
                      <Button label="Новый чат" icon="plus" press={() => start()} />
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
                <Hint>В этом диалоге агент получает только твой пример и сохранённые инструкции.</Hint>
              )}
              {!support && !preview && (
                <View style={{ gap: 14 }}>
                  {!ready.length && view.canConnect && (
                    <Button
                      label="Подключить провайдера"
                      icon="plus"
                      primary
                      testID="agent-onboard"
                      press={() => go({ page: "connect" })}
                    />
                  )}
                  {ready.length > 0 && page.page === "new" && !page.capture && (
                    <Hint>Укажи задачу и добавь через @ заметку, человека или файл.</Hint>
                  )}
                </View>
              )}
              {support && (
                <>
                  <Hint>
                    {develop
                      ? "Задача попадёт в очередь доработок. Агент сможет читать исходники Doompile и предложить патч. Ты увидишь его в чате до выпуска."
                      : "Обращение попадёт в закрытую очередь исправлений Doompile. Не указывай пароли и личные данные. За статусом можно следить в чате."}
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
                            <Hint key={i}>
                              {event.secondsAgo + " с назад · " + diagnosticLabels[event.name]}
                            </Hint>
                          ))}
                      </View>
                    )}
                  </Section>
                </>
              )}
            </ScrollView>
            {onboarding}
            {input(false)}
          </>
        ) : (
          <AgentSettings
            key={page.page}
            agents={agents}
            data={view}
            notes={notes}
            state={page}
            open={go}
            login={login}
            setLogin={setLogin}
            resume={previous?.page === "new" || previous?.page === "threads"}
            back={back}
            saved={saved}
            run={run}
            refresh={load}
            busy={busy}
            start={start}
          />
        )}
      </View>
    );
  };
  if (Platform.OS !== "ios") return renderPage(page);
  return (previous ? [previous, page] : [page]).map((route) => (
    <BackLayer
      key={route.page}
      covered={route !== page}
      disabled={busy}
      background={c.background}
      onBack={back}
    >
      {renderPage(route)}
    </BackLayer>
  ));
}
