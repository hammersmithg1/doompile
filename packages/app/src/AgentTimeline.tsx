import { useRef, useState, type ComponentProps } from "react";
import { ScrollView, Text, View } from "react-native";
import { Pressable, useHover, webA11y } from "./Ui";
import { requestLabels, type VoidIdentity } from "./agents";
import { useReducedMotion } from "./useReducedMotion";
import type { AgentControls } from "./agent-client";
import { Reply } from "./AgentReply";
import { AgentByline, LiveTurn, Reveal } from "./AgentMotion";
import { Button, Field, Hint, Line, Section, State, s, usePalette } from "./AgentUI";
import type { AgentEvent, AgentRuntime, AgentThread, Anchor, Ticket } from "./agents";
import { diagnosticLabels, diagnosticSummary, type Diagnostic, inProgress, statusLabel } from "./agents";
import { Icon, useDesktop } from "./Ui";
import type { NoteSummary } from "./types";

const time = (at: number) => new Date(at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
const date = (at: number) => new Date(at).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
function eventDetail(event: AgentEvent) {
  if (event.kind !== "ticket" || !event.detail?.startsWith("{")) return event.detail;
  try {
    const info = JSON.parse(event.detail) as Diagnostic;
    return [
      diagnosticSummary(info),
      ...info.recent.map((e) => e.secondsAgo + " с назад · " + diagnosticLabels[e.name]),
    ].join("\n");
  } catch {
    return event.detail;
  }
}
export function threadTime(at: number) {
  return new Date(at).toDateString() === new Date().toDateString() ? time(at) : date(at);
}
const ticketLabel = (thread: AgentThread, ticket?: Ticket) =>
  thread.status === "done" && thread.ticket
    ? ticketStates[ticket?.status ?? thread.summary?.ticketStatus ?? ""] || "Заявка передана"
    : undefined;
export function ThreadRow({
  thread,
  press,
  last,
  ticket,
}: {
  thread: AgentThread;
  press: () => void;
  last: boolean;
  ticket?: Ticket;
}) {
  const c = usePalette();
  const desktop = useDesktop();
  const { hovered, ...hover } = useHover();
  const isMcp = thread.channel === "mcp";
  const { note, account, action } = thread.summary ?? {};
  const title = note ? note + " · " + thread.title : thread.title;
  const activity = inProgress(thread.status) || thread.status === "failed" || isMcp ? action : undefined;
  const by = [
    thread.ticket ? "№" + thread.ticket : thread.preview ? "Проверка" : isMcp ? thread.name : undefined,
    account,
  ]
    .filter(Boolean)
    .join(" · ");
  const icon = isMcp
    ? "globe2"
    : thread.develop
      ? "code2"
      : thread.ticket
        ? "circle-alert"
        : note
          ? "highlighter"
          : thread.preview
            ? "play"
            : "square-pen";
  const progress = inProgress(thread.status);
  const state = ticketLabel(thread, ticket) ?? statusLabel[thread.status];
  const label = thread.ticket ? "Заявка №" + thread.ticket : by;
  const color =
    thread.status === "failed"
      ? c.danger
      : thread.status === "waiting"
        ? c.link
        : progress
          ? c.accent
          : c.muted;
  return (
    <Pressable
      {...(desktop ? hover : {})}
      onPress={press}
      accessibilityRole="button"
      testID={"agent-thread-" + thread.id}
      accessibilityLabel={[title, state, by, activity].filter(Boolean).join(" · ")}
      style={({ pressed }) => [
        s.inline,
        {
          gap: 11,
          paddingVertical: desktop ? 9 : 11,
          borderRadius: 10,
          paddingHorizontal: 7,
          backgroundColor: pressed || hovered ? c.tool : "transparent",
        },
      ]}
    >
      <View
        style={{
          width: 32,
          height: 32,
          borderWidth: 1,
          borderRadius: 10,
          borderColor: c.line,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon name={icon} color={color} size={17} />
      </View>
      <View style={[s.fill, { gap: 4 }]}>
        <Text
          numberOfLines={1}
          style={{
            color: c.text,
            fontSize: desktop ? 14 : 16,
            lineHeight: 20,
            fontWeight: thread.unread ? "600" : "500",
          }}
        >
          {thread.title}
        </Text>
        {!!activity && (
          <Text numberOfLines={1} style={{ color, fontSize: 13 }}>
            {state + " · " + activity}
          </Text>
        )}
        <Text numberOfLines={1} style={{ color: c.muted, fontSize: desktop ? 12 : 13, lineHeight: 17 }}>
          {[
            !activity && (thread.ticket || progress || thread.status === "failed") ? state : null,
            note,
            label,
            threadTime(thread.updated),
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </View>
      {thread.unread || progress ? (
        <View style={{ backgroundColor: color, width: 7, height: 7, borderRadius: 4 }} />
      ) : null}
    </Pressable>
  );
}
export function Selection({
  source,
  open,
  notes,
}: {
  source: Anchor;
  open?: (id: string) => void;
  notes: NoteSummary[];
}) {
  const c = usePalette();
  const [whole, set] = useState(false);
  return (
    <View style={{ gap: 7, borderLeftWidth: 3, borderColor: c.accent, paddingLeft: 12 }}>
      <View style={s.inline}>
        <Icon name="highlighter" color={c.accent} size={16} />
        <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, fontWeight: "600", color: c.text }}>
          {notes.find((n) => n.id === source.id)?.title || "Выделенный фрагмент"}
        </Text>
      </View>
      <Pressable
        onPress={() => set(!whole)}
        accessibilityRole="button"
        accessibilityLabel={whole ? "Свернуть выделение" : "Показать выделение"}
      >
        <Text numberOfLines={whole ? undefined : 4} style={{ color: c.muted, fontSize: 14, lineHeight: 20 }}>
          {source.text}
        </Text>
      </Pressable>
      {open && (
        <View style={s.inline}>
          <Button label="К заметке" icon="arrow-up-right" press={() => open(source.id)} />
        </View>
      )}
    </View>
  );
}

type ActionProps = {
  busy: boolean;
  open: (id: string) => void;
  decide: (id: number, accept: boolean) => void;
  answer: (id: number, text?: string) => void;
  review: (event: AgentEvent) => void;
  undo: (id: number) => void;
  notes: NoteSummary[];
  identity: VoidIdentity;
  origin: string;
  send: AgentControls["send"];
};
const ticketStates: Record<string, string> = {
  queued: "В очереди исправлений",
  claimed: "В работе",
  testing: "На проверке",
  released: "Исправление выпущено",
  needs_info: "Нужны подробности",
};
const labels = {
  pending: "Ждёт ответа",
  accepted: "Подтверждено",
  rejected: "Отклонено",
  done: "Готово",
  failed: "Ошибка",
  cancelled: "Отменено",
};
const icons: Record<string, ComponentProps<typeof Icon>["name"]> = {
  search: "search",
  fetch: "file-text",
  list_notes: "list-tree",
  backlinks: "link2",
  note_history: "history",
  read_attachment: "paperclip",
  create_note: "square-pen",
  daily_capture: "inbox",
  read_day: "calendar",
  edit_selection: "highlighter",
  edit_note: "square-pen",
  append_note: "square-pen",
  set_task: "list-checks",
  inspect_view: "layers",
  control_device: "settings2",
  capabilities: "lock-keyhole",
  create_folder: "folder",
  organize_file: "folder",
  list_files: "folder",
  read_file: "file",
  service_tools: "globe2",
  service_call: "globe2",
  trash_note: "trash2",
  plan_meeting: "calendar",
  move_note: "list-tree",
};
function Message({ item, identity, open, origin }: ActionProps & { item: AgentEvent }) {
  const c = usePalette(),
    desktop = useDesktop();
  if (item.kind === "assistant")
    return (
      <View testID={"agent-reply-" + item.id} style={{ gap: 9 }}>
        <AgentByline identity={identity} caption={time(item.time)} />
        <Reply text={item.text} open={open} origin={origin} />
      </View>
    );
  return (
    <View style={{ alignSelf: "flex-end", maxWidth: "94%", alignItems: "flex-end", gap: 6 }}>
      {(item.screen || !!item.references?.length) && (
        <View style={[s.wrap, { justifyContent: "flex-end" }]}>
          {!!item.screen && (
            <View style={[s.inline, { gap: 4, paddingHorizontal: 5 }]}>
              <Icon name="layers" size={13} color={c.muted} />
              <Text numberOfLines={1} style={{ color: c.muted, fontSize: 12, flexShrink: 1 }}>
                {item.screen}
              </Text>
            </View>
          )}
          {item.references?.map((ref) => {
            const link = ref.kind === "note" || ref.kind === "person";
            return (
              <Pressable
                key={ref.id}
                disabled={!link}
                accessibilityRole={link ? "button" : "text"}
                onPress={() => open(ref.id)}
                style={[s.inline, { paddingHorizontal: 6, gap: 4, maxWidth: "100%" }]}
              >
                <Icon
                  name={
                    ref.kind === "file"
                      ? "file"
                      : ref.kind === "bb"
                        ? "history"
                        : ref.kind === "person"
                          ? "user"
                          : "file-text"
                  }
                  size={13}
                  color={c.muted}
                />
                <Text numberOfLines={1} style={{ fontSize: 12, color: c.muted, flexShrink: 1 }}>
                  {ref.kind === "bb" ? "bb · " : ""}
                  {ref.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
      {/* AppKit's selectable text doesn't honor padding. Keep insets on the
        container so glyphs don't touch the rounded corners on any host. */}
      <View
        testID={"agent-bubble-" + item.id}
        style={{
          paddingHorizontal: 15,
          paddingVertical: 11,
          backgroundColor: c.tool,
          borderRadius: 18,
          borderBottomRightRadius: 6,
          maxWidth: "100%",
        }}
      >
        <Text
          testID={"agent-bubble-text-" + item.id}
          selectable
          style={{ color: c.text, fontSize: desktop ? 15 : 16, lineHeight: desktop ? 22 : 23 }}
        >
          {item.text}
        </Text>
      </View>
      <View style={{ paddingRight: 3 }}>
        <Text style={{ fontSize: 11, color: c.muted }}>{time(item.time)}</Text>
      </View>
    </View>
  );
}

function Detail({ value, tone, id }: { value: string; tone?: "before" | "after"; id?: number }) {
  const c = usePalette();
  const desktop = useDesktop();
  return (
    <View
      testID={id ? "agent-detail-" + id : undefined}
      style={{
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 10,
        backgroundColor: tone === "before" ? c.urgent : tone === "after" ? c.limeSoft : c.tool,
      }}
    >
      <Text
        selectable
        testID={id ? "agent-detail-text-" + id : undefined}
        style={{ fontSize: desktop ? 13.5 : 15, color: c.text, lineHeight: desktop ? 20 : 22 }}
      >
        {value}
      </Text>
    </View>
  );
}

const serviceKeys: Record<string, string> = {
  title: "Название",
  name: "Имя",
  to: "Кому",
  cc: "Копия",
  bcc: "Скрытая копия",
  subject: "Тема",
  body: "Текст",
  description: "Описание",
  url: "Ссылка",
  date: "Дата",
  start: "Начало",
  end: "Конец",
  reference: "Результат",
  query: "Запрос",
  status: "Статус",
};
function ServiceDetails({ detail, id }: { detail: string; id: number }) {
  const c = usePalette();
  const [raw, toggle] = useState(false);
  let entries: [string, unknown][] = [];
  try {
    const args = JSON.parse(detail);
    if (args && typeof args === "object" && !Array.isArray(args)) entries = Object.entries(args);
  } catch {
    /* The service may also return plain text. */
  }
  if (!entries.length || entries.length > 24) return <Detail value={detail} id={id} />;
  return (
    <View style={{ gap: 7 }}>
      {raw ? (
        <Detail value={detail} id={id} />
      ) : (
        <View style={{ paddingHorizontal: 13, borderRadius: 12, backgroundColor: c.tool }}>
          {entries.map(([key, value], i) => {
            const title = Object.hasOwn(serviceKeys, key) ? serviceKeys[key] : key;
            return (
              <View
                key={key}
                style={{ paddingVertical: 10, gap: 4, borderTopWidth: i ? 1 : 0, borderTopColor: c.line }}
              >
                <Text style={{ fontWeight: "500", fontSize: 12, lineHeight: 17, color: c.muted }}>
                  {title}
                  {title !== key ? " · " + key : ""}
                </Text>
                <Text selectable style={{ fontSize: 15, lineHeight: 21, color: c.text }}>
                  {typeof value === "string" && value.trim() ? value : JSON.stringify(value, null, 2)}
                </Text>
              </View>
            );
          })}
        </View>
      )}
      <Pressable
        onPress={() => toggle(!raw)}
        accessibilityRole="button"
        style={({ pressed }) => [
          s.inline,
          { gap: 5, alignSelf: "flex-start", paddingVertical: 6, opacity: pressed ? 0.65 : 1 },
        ]}
      >
        <Icon name="code2" color={c.muted} size={14} />
        <Text style={{ fontSize: 12, color: c.muted }}>{raw ? "В виде списка" : "Показать JSON"}</Text>
      </Pressable>
    </View>
  );
}

function OwnerPrompt({ item, answer, review, busy }: ActionProps & { item: AgentEvent }) {
  const c = usePalette();
  const [draft, set] = useState("");
  const access = item.kind === "access";
  const active = item.status === "pending";
  const title = access && item.scope ? requestLabels[item.scope] : "Уточнение";
  if (!active)
    return (
      <View style={{ gap: 4 }}>
        <Hint emphasis>
          {title}
          {item.status === "rejected" ? " · пропущено" : ""}
        </Hint>
        <Hint>{item.text}</Hint>
      </View>
    );
  return (
    <View
      testID={"agent-" + item.kind + "-request"}
      style={{
        gap: 12,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: c.line,
        padding: 14,
        backgroundColor: c.surface,
      }}
    >
      <View style={s.inline}>
        <Icon name={access ? "lock-keyhole" : "quote"} size={16} color={c.accent} />
        <Text style={{ color: c.accent, flex: 1, fontSize: 13, fontWeight: "600" }}>{title}</Text>
      </View>
      <Text selectable style={{ color: c.text, fontSize: 16, lineHeight: 23, fontWeight: "500" }}>
        {item.text}
      </Text>
      {!access && (
        <>
          {item.options?.map((option, i) => (
            <Pressable
              key={i}
              testID={"agent-option-" + i}
              accessibilityRole="button"
              onPress={() => answer(item.id, option)}
              disabled={busy}
              style={({ pressed }) => [
                s.inline,
                {
                  paddingHorizontal: 11,
                  paddingVertical: 11,
                  gap: 10,
                  minHeight: 44,
                  borderRadius: 11,
                  backgroundColor: pressed ? c.limeSoft : c.tool,
                },
              ]}
            >
              <Text style={{ color: c.text, fontSize: 15, lineHeight: 21, flex: 1 }}>{option}</Text>
              <Icon name="arrow-up-right" color={c.muted} size={15} />
            </Pressable>
          ))}
          <Field
            testID="agent-custom-answer"
            label="Свой ответ"
            placeholder="Свой ответ"
            multiline
            maxLength={4000}
            editable={!busy}
            value={draft}
            onChangeText={set}
            style={{ minHeight: 60, maxHeight: 110 }}
          />
        </>
      )}
      {access && (
        <Hint>
          {item.scope === "screen"
            ? "Поделиться текущей вкладкой до конца задачи. Права на данные сохранятся."
            : "Ты сам выберешь права. Они будут действовать во всех чатах агента."}
        </Hint>
      )}
      <View style={s.wrap}>
        <Button
          testID="agent-skip-request"
          label={access ? "Отказать" : "Пропустить"}
          quiet
          disabled={busy}
          press={() => answer(item.id)}
        />
        <Button
          testID="agent-answer"
          label={access ? (item.scope === "screen" ? "Прикрепить" : "Настроить доступ") : "Ответить"}
          primary
          grow
          disabled={busy || (!access && !draft.trim())}
          press={() => (access ? review(item) : answer(item.id, draft.trim()))}
        />
      </View>
    </View>
  );
}

function Plan({ item }: { item: AgentEvent }) {
  const c = usePalette();
  const total = item.options?.length ?? 0,
    done = item.completed ?? 0;
  const [manual, set] = useState<boolean>();
  const open = manual ?? done < total;
  return (
    <View
      testID="agent-plan"
      style={{
        gap: 9,
        paddingHorizontal: 13,
        paddingVertical: 11,
        borderWidth: 1,
        borderRadius: 13,
        borderColor: c.line,
        backgroundColor: c.surface,
      }}
    >
      <Pressable
        style={s.inline}
        onPress={() => set(!open)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        {...webA11y({ expanded: open })}
      >
        <Icon name="list-checks" size={16} color={c.accent} />
        <Text style={{ color: c.text, fontSize: 14, fontWeight: "600", flex: 1 }}>План</Text>
        <Text style={{ color: c.muted, fontSize: 12 }}>
          {done} из {total}
        </Text>
        <Icon name="chevron-right" size={14} rotate={open ? 90 : 0} color={c.muted} />
      </Pressable>
      <View style={[s.inline, { gap: 4 }]}>
        {item.options?.map((_, i) => (
          <View
            key={i}
            style={{ height: 3, flex: 1, borderRadius: 2, backgroundColor: i < done ? c.accent : c.line }}
          />
        ))}
      </View>
      {open &&
        item.options?.map((step, i) => (
          <View key={i} style={s.inline}>
            <View style={{ width: 18, alignItems: "center" }}>
              {i < done ? (
                <Icon name="circle-check" size={14} color={c.accent} />
              ) : (
                <Text style={{ fontSize: 12, color: c.muted }}>{i + 1}</Text>
              )}
            </View>
            <Text
              style={{
                flex: 1,
                fontSize: 14,
                color: i === done ? c.text : c.muted,
                lineHeight: 19,
                fontWeight: i === done ? "500" : "400",
              }}
            >
              {step}
            </Text>
          </View>
        ))}
    </View>
  );
}
function TimelineEvent({
  item,
  busy,
  open,
  decide,
  undo,
  notes,
  origin,
  motion,
  ...actions
}: ActionProps & { item: AgentEvent; motion: boolean }) {
  const [expanded, toggle] = useState(item.kind === "suggestion" && item.status === "failed");
  const c = usePalette();
  const approve = item.kind === "approval" || item.kind === "suggestion";
  const pending = approve && item.status === "pending";
  const title = item.noteId && notes.find((n) => n.id === item.noteId)?.title;
  const details = !!item.detail || item.before !== undefined || item.undo || !!item.noteId;
  const show = pending || expanded;
  if (item.kind === "step") return <Reply text={item.text} origin={origin} open={open} small />;
  const icon =
    item.kind === "ticket"
      ? "inbox"
      : item.kind === "error"
        ? "circle-alert"
        : pending
          ? "pause"
          : item.kind === "result"
            ? "check"
            : item.kind === "suggestion"
              ? "highlighter"
              : (icons[item.tool ?? ""] ?? "circle-check");
  const tone = item.kind === "error" || item.status === "failed" ? c.danger : pending ? c.accent : c.muted;
  const status =
    item.status &&
    (pending
      ? "Нужно твоё решение"
      : item.status === "done"
        ? item.approval
          ? "Подтверждено"
          : undefined
        : labels[item.status]);
  const short =
    item.tool === "search" && item.detail?.startsWith("Поиск · ")
      ? item.detail.split("\n")[0]
      : item.kind === "ticket" && !expanded
        ? item.text.replace(/^(Патч для проверки · [0-9a-f]{8})[0-9a-f]{32}$/, "$1")
        : item.text;
  const label = title && !show ? short + " · " + title : short;
  return (
    <View
      testID={"agent-event-" + item.id}
      style={[
        { gap: 7 },
        pending && {
          padding: 14,
          borderRadius: 15,
          borderWidth: 1,
          borderColor: c.accent,
          backgroundColor: c.surface,
        },
      ]}
    >
      <Pressable
        accessibilityRole={details ? "button" : undefined}
        accessible={!!details}
        accessibilityLabel={item.text}
        accessibilityState={details ? { expanded: show } : undefined}
        {...webA11y({ expanded: details ? show : undefined })}
        disabled={!details || pending}
        onPress={() => toggle(!expanded)}
        testID={"agent-disclose-" + item.id}
        style={({ pressed }) => [
          s.inline,
          { gap: 9, minHeight: 32, paddingVertical: 4, opacity: pressed ? 0.65 : 1 },
        ]}
      >
        <Icon name={icon} color={tone} size={16} />
        <View style={[s.fill, { gap: 2 }]}>
          <Text
            numberOfLines={show ? undefined : 2}
            style={{ color: pending ? c.text : tone, fontWeight: "500", fontSize: 14, lineHeight: 20 }}
          >
            {show ? item.text : label}
          </Text>
          {!!status && <Hint>{status}</Hint>}
        </View>
        {details && !pending ? (
          <Icon name="chevron-right" rotate={expanded ? 90 : 0} size={15} color={c.muted} />
        ) : (
          <Text style={{ fontSize: 11, color: c.muted }}>{time(item.time)}</Text>
        )}
      </Pressable>
      {show && (
        <Reveal motion={motion && !pending}>
          <View style={{ gap: 8, paddingLeft: pending ? 0 : 24, paddingBottom: 5 }}>
            {!!item.noteId && (
              <Pressable
                onPress={() => open(item.noteId!)}
                accessibilityRole="button"
                style={[s.inline, { minHeight: 29 }]}
              >
                <Icon name="file-text" size={14} color={c.link} />
                <Text numberOfLines={2} style={{ color: c.link, fontSize: 13, flexShrink: 1 }}>
                  {title || "Открыть заметку"}
                </Text>
              </Pressable>
            )}
            {!!item.recipients?.length && (
              <Hint emphasis>
                Перемещение меняет доступ для «{item.recipients.join("», «")}». Новые права нужно подтвердить
                отдельно.
              </Hint>
            )}
            {!!item.detail &&
              (item.tool === "service_call" ? (
                <ServiceDetails id={item.id} detail={item.detail} />
              ) : (
                <Detail id={item.id} value={eventDetail(item)!} />
              ))}
            {item.before !== undefined && (
              <>
                <Hint>Было</Hint>
                <Detail value={item.before} tone="before" />
                <Hint>Предложение</Hint>
                <Detail value={item.after || "Удалить фрагмент"} tone="after" />
              </>
            )}
            {pending && (
              <View style={[s.inline, { marginTop: 4 }]}>
                <Button
                  grow
                  label="Отклонить"
                  testID="agent-reject"
                  disabled={busy}
                  press={() => decide(item.id, false)}
                />
                <Button
                  grow
                  primary
                  label={item.kind === "suggestion" ? "Принять" : "Разрешить"}
                  icon="check"
                  testID="agent-approve"
                  disabled={busy}
                  press={() => decide(item.id, true)}
                />
              </View>
            )}
            {item.undo && item.status === "done" && (
              <View style={s.inline}>
                <Button
                  label="Отменить правку"
                  icon="undo2"
                  disabled={busy}
                  press={() => undo(item.id)}
                  testID="agent-undo"
                />
              </View>
            )}
          </View>
        </Reveal>
      )}
    </View>
  );
}

function historyBlocks(log: AgentEvent[]) {
  const confirmed = new Set(
    log
      .filter((e) => e.kind === "tool")
      .map((e) => e.approval)
      .filter(Boolean),
  );
  const result: { items: AgentEvent[]; work: boolean; done?: number }[] = [];
  let plan = -1;
  for (const item of log) {
    if (item.status === "accepted" && confirmed.has(item.id)) continue;
    if (item.kind === "user") plan = -1;
    if (item.kind === "plan" && plan >= 0) {
      result[plan].items = [item];
      continue;
    }
    const work = ["tool", "result", "step"].includes(item.kind);
    const prev = result.at(-1);
    // Fold a window command and its success receipt into one action.
    const action = prev?.items.at(-1);
    if (
      item.kind === "result" &&
      action?.kind === "tool" &&
      action.status === "done" &&
      (action.tool === "control_device" || action.tool === "inspect_view") &&
      !item.detail
    ) {
      prev!.items[prev!.items.length - 1] = { ...action, text: item.text };
      continue;
    }
    if (work && prev?.work) prev.items.push(item);
    else {
      if (prev?.work) prev.done = item.time;
      if (item.kind === "plan") plan = result.length;
      result.push({ work, items: [item] });
    }
  }
  return result;
}
function Trace({
  items,
  done,
  motion,
  ...actions
}: ActionProps & { items: AgentEvent[]; done?: number; motion: boolean }) {
  const c = usePalette();
  const [toggle, set] = useState<boolean>();
  const collapsible = items.length > 2;
  const show = toggle ?? (!collapsible || !done);
  const count = items.filter((i) => i.kind === "tool").length;
  const elapsed = Math.round(((done ?? items.at(-1)!.time) - items[0].time) / 1000);
  const caption = [
    count ? "Действия · " + count : "Ход работы",
    done && elapsed > 0
      ? (elapsed >= 60 ? Math.floor(elapsed / 60) + " мин " : "") + (elapsed % 60) + " с"
      : "",
  ]
    .filter(Boolean)
    .join("  ·  ");
  return (
    <View style={{ gap: 6 }}>
      {collapsible && (
        <Pressable
          testID={"agent-trace-" + items[0].id}
          accessibilityRole="button"
          accessibilityState={{ expanded: show }}
          {...webA11y({ expanded: show })}
          onPress={() => set(!show)}
          style={({ pressed }) => [s.inline, { minHeight: 32, opacity: pressed ? 0.65 : 1 }]}
        >
          <Icon name={done ? "circle-check" : "layers"} color={c.muted} size={16} />
          <Text style={{ fontWeight: "500", fontSize: 13, color: c.muted }}>{caption}</Text>
          <Icon name="chevron-right" rotate={show ? 90 : 0} size={14} color={c.muted} />
        </Pressable>
      )}
      {show && (
        <View
          style={[
            { gap: 4 },
            collapsible && { marginLeft: 7, paddingLeft: 14, borderLeftWidth: 1, borderColor: c.line },
          ]}
        >
          {items.map((item) => (
            <View key={item.id} style={item.kind === "step" ? { paddingVertical: 5 } : undefined}>
              <TimelineEvent item={item} motion={motion} {...actions} />
            </View>
          ))}
        </View>
      )}
    </View>
  );
}
export function Timeline({
  thread,
  account,
  ticket,
  log,
  more,
  older,
  stop,
  ...actions
}: ActionProps & {
  thread: AgentThread;
  account?: AgentRuntime;
  ticket?: Ticket;
  log: AgentEvent[];
  more: boolean;
  older: () => void;
  stop: () => void;
}) {
  const c = usePalette();
  const list = useRef<ScrollView>(null);
  const follow = useRef(true);
  const [jump, showJump] = useState(false);
  const firstRender = useRef(log.at(-1)?.id ?? 0);
  const reduced = useReducedMotion();
  const active = inProgress(thread.status);
  const last = log.at(-1);
  const blocks = historyBlocks(log);
  const subtitle = thread.preview
    ? "Проверка"
    : thread.develop
      ? "Доработка"
      : thread.ticket
        ? "Обращение"
        : thread.channel === "mcp"
          ? thread.name
          : undefined;
  const toBottom = (animated: boolean) => list.current?.scrollToEnd({ animated: animated && !reduced });
  return (
    <>
      <View
        style={[
          s.inline,
          { paddingHorizontal: 16, paddingVertical: 9, borderBottomWidth: 1, borderColor: c.line },
        ]}
      >
        <State value={thread.status} label={ticketLabel(thread, ticket)} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ fontSize: 12, color: c.muted }}>
            {[subtitle, account?.name].filter(Boolean).join(" · ")}
          </Text>
        </View>
        {active && (
          <Button label="Стоп" icon="square" quiet press={stop} disabled={actions.busy} testID="agent-stop" />
        )}
      </View>
      <View style={s.fill}>
        <ScrollView
          ref={list}
          style={s.fill}
          testID="agent-timeline"
          contentContainerStyle={[s.body, { gap: 16, paddingBottom: 16 }]}
          scrollEventThrottle={50}
          keyboardShouldPersistTaps="handled"
          onScroll={(e) => {
            const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
            follow.current = contentOffset.y + layoutMeasurement.height > contentSize.height - 70;
            showJump(!follow.current);
          }}
          onLayout={() => {
            if (follow.current) toBottom(false);
          }}
          onContentSizeChange={() => {
            if (follow.current) toBottom(false);
            else showJump(true);
          }}
        >
          {thread.source && <Selection source={thread.source} open={actions.open} notes={actions.notes} />}
          {ticket && (
            <Section>
              <Line
                label={"Заявка №" + ticket.id}
                detail={[ticketStates[ticket.status] ?? ticket.status, ticket.release]
                  .filter(Boolean)
                  .join(" · ")}
                icon="inbox"
                last
              />
            </Section>
          )}
          {more && (
            <Button
              label="Раньше"
              press={() => {
                follow.current = false;
                older();
              }}
            />
          )}
          {blocks.map(({ items, work, done }) => {
            const item = items[0];
            return (
              <Reveal key={item.id} motion={!reduced && item.id > firstRender.current}>
                {work ? (
                  <Trace items={items} done={done} motion={!reduced} {...actions} />
                ) : item.kind === "user" || item.kind === "answer" || item.kind === "assistant" ? (
                  <Message item={item} {...actions} />
                ) : item.kind === "plan" ? (
                  <Plan item={item} />
                ) : item.kind === "question" || item.kind === "access" ? (
                  <OwnerPrompt item={item} {...actions} />
                ) : (
                  <TimelineEvent item={item} motion={!reduced} {...actions} />
                )}
              </Reveal>
            );
          })}
          {active && thread.status !== "waiting" && (
            <LiveTurn
              thread={thread}
              identity={actions.identity}
              origin={actions.origin}
              open={actions.open}
              send={actions.send}
            />
          )}
        </ScrollView>
        {jump && (
          <View
            style={{
              position: "absolute",
              alignSelf: "center",
              bottom: 8,
              borderRadius: 10,
              backgroundColor: c.surface,
              borderWidth: 1,
              borderColor: c.line,
            }}
          >
            <Button
              label={last?.status === "pending" ? "К запросу" : "К последнему"}
              icon="arrow-down"
              quiet
              press={() => {
                follow.current = true;
                toBottom(true);
              }}
            />
          </View>
        )}
      </View>
    </>
  );
}
