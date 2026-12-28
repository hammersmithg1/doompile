import { useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { Button, Hint, Line, Section, State, s, usePalette } from "./AgentUI";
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
  const isMcp = thread.channel === "mcp";
  const { note, account, action } = thread.summary ?? {};
  const title = note ? note + " · " + thread.title : thread.title;
  const activity = inProgress(thread.status) || thread.status === "failed" || isMcp ? action : undefined;
  const by = [thread.ticket ? "№" + thread.ticket : (thread.preview ? "Проверка · " : "") + thread.name, account]
    .filter(Boolean)
    .join(" · ");
  const icon = isMcp
    ? "globe2"
    : thread.channel === "support"
      ? "circle-alert"
      : thread.source || note
        ? "highlighter"
        : "users";
  return (
    <Pressable
      onPress={press}
      accessibilityRole="button"
      testID={"agent-thread-" + thread.id}
      accessibilityLabel={[title, ticketLabel(thread, ticket) ?? statusLabel[thread.status], by, activity]
        .filter(Boolean)
        .join(" · ")}
      style={({ pressed }) => [
        s.line,
        {
          alignItems: "flex-start",
          paddingVertical: 13,
          backgroundColor: pressed ? c.tool : c.surface,
          borderBottomWidth: last ? 0 : 1,
          borderColor: c.line,
        },
      ]}
    >
      <View style={{ marginTop: 1 }}>
        <Icon name={icon} size={18} color={thread.unread ? c.accent : c.muted} />
        {thread.unread && (
          <View
            style={{
              backgroundColor: c.accent,
              position: "absolute",
              right: -3,
              top: -1,
              width: 6,
              height: 6,
              borderRadius: 4,
            }}
          />
        )}
      </View>
      <View style={[s.fill, { gap: 7 }]}>
        <Text
          numberOfLines={2}
          style={{
            color: c.text,
            fontSize: desktop ? 14 : 16,
            lineHeight: 20,
            fontWeight: thread.unread ? "600" : "500",
          }}
        >
          {title}
        </Text>
        {!!activity && (
          <Text numberOfLines={1} style={{ color: c.muted, fontSize: 13, lineHeight: 18 }}>
            {activity}
          </Text>
        )}
        <View style={s.wrap}>
          <State value={thread.status} label={ticketLabel(thread, ticket)} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: c.muted, fontSize: 13, lineHeight: 18 }}>
            {by}
          </Text>
        </View>
      </View>
      <Text style={{ fontSize: 12, lineHeight: 20, color: c.muted }}>{threadTime(thread.updated)}</Text>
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
  decide: (event: number, accept: boolean) => void;
  undo: (event: number) => void;
  notes: NoteSummary[];
};
const labels = {
  pending: "Ожидает",
  accepted: "Подтверждено",
  rejected: "Отклонено",
  done: "Выполнено",
  failed: "Ошибка",
  cancelled: "Отменено",
};
const ticketStates: Record<string, string> = {
  queued: "В очереди исправлений",
  claimed: "В работе",
  testing: "На проверке",
  released: "Исправление выпущено",
  needs_info: "Нужны подробности",
};
function TimelineEvent({ item, busy, open, decide, undo, notes }: ActionProps & { item: AgentEvent }) {
  const [expanded, toggle] = useState(item.kind === "suggestion" && item.status === "failed");
  const c = usePalette();
  const desktop = useDesktop();
  const question = item.kind === "approval" || item.kind === "suggestion";
  const pending = question && item.status === "pending";
  const message = item.kind === "user" || item.kind === "assistant";
  const details = !!item.detail || item.before !== undefined || item.undo;
  const show = pending || expanded;
  const title = item.noteId && notes.find((n) => n.id === item.noteId)?.title;
  const small = desktop ? 13 : 14;
  const body = { fontSize: desktop ? 15 : 16, lineHeight: desktop ? 22 : 23, color: c.text };
  if (message)
    return (
      <View
        style={{
          alignSelf: item.kind === "user" ? "flex-end" : "stretch",
          gap: 5,
          maxWidth: item.kind === "user" ? "94%" : "100%",
        }}
      >
        <Text
          selectable
          style={[
            body,
            item.kind === "user" && {
              backgroundColor: c.tool,
              borderRadius: 15,
              paddingHorizontal: 13,
              paddingVertical: 9,
            },
          ]}
        >
          {item.text}
        </Text>
        <Text
          style={{ fontSize: 11, color: c.muted, alignSelf: item.kind === "user" ? "flex-end" : "flex-start" }}
        >
          {time(item.time)}
        </Text>
      </View>
    );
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
              : item.status === "done"
                ? "circle-check"
                : item.kind === "step"
                  ? "layers"
                  : "history";
  return (
    <View
      testID={"agent-event-" + item.id}
      style={[
        { gap: 7 },
        pending && {
          borderWidth: 1,
          borderColor: c.accent,
          padding: 12,
          borderRadius: 13,
          backgroundColor: c.surface,
        },
      ]}
    >
      <Pressable
        accessible={!!details}
        accessibilityRole={details ? "button" : undefined}
        disabled={!details || pending}
        onPress={() => toggle(!expanded)}
        style={[s.inline, { alignItems: "flex-start", gap: 9 }]}
      >
        <View style={{ marginTop: 2 }}>
          <Icon name={icon} color={item.kind === "error" ? c.danger : pending ? c.accent : c.muted} size={16} />
        </View>
        <View style={[s.fill, { gap: 3 }]}>
          <Text
            style={{
              color: item.kind === "error" ? c.danger : pending || item.kind === "ticket" ? c.text : c.muted,
              fontWeight: pending ? "600" : "500",
              fontSize: small,
              lineHeight: 19,
            }}
          >
            {item.text}
          </Text>
          {!!item.status && (question || show || item.status !== "done" || !!item.approval) && (
            <Hint>
              {pending
                ? "Нужно твоё решение"
                : item.approval && item.status === "done"
                  ? "Выполнено с твоего согласия"
                  : labels[item.status]}
            </Hint>
          )}
        </View>
        {details && !pending ? (
          <Icon name="chevron-right" color={c.muted} rotate={show ? 90 : 0} size={15} />
        ) : (
          <Text style={{ fontSize: 11, lineHeight: 19, color: c.muted }}>{time(item.time)}</Text>
        )}
      </Pressable>
      {item.noteId && (
        <Pressable
          onPress={() => open(item.noteId!)}
          accessibilityRole="button"
          style={[s.inline, { paddingLeft: 25, minHeight: 26 }]}
        >
          <Icon name="file-text" size={14} color={c.link} />
          <Text numberOfLines={1} style={{ color: c.link, fontSize: small, flexShrink: 1 }}>
            {title || "Открыть заметку"}
          </Text>
        </Pressable>
      )}
      {show && !!item.recipients?.length && (
        <Hint emphasis>
          Перемещение затрагивает доступ профилей «{item.recipients.join("», «")}». Новые права нужно подтвердить
          отдельно.
        </Hint>
      )}
      {show && !!item.detail && (
        <Text
          selectable
          style={{
            backgroundColor: c.tool,
            color: c.text,
            borderRadius: 8,
            fontSize: small,
            lineHeight: 19,
            padding: 10,
          }}
        >
          {eventDetail(item)}
        </Text>
      )}
      {show && item.before !== undefined && (
        <View style={{ gap: 6 }}>
          <Hint>Было</Hint>
          <Text selectable style={[body, { backgroundColor: c.urgent, borderRadius: 8, padding: 9 }]}>
            {item.before}
          </Text>
          <Hint>Предложение</Hint>
          <Text selectable style={[body, { backgroundColor: c.limeSoft, borderRadius: 8, padding: 9 }]}>
            {item.after || "Удалить фрагмент"}
          </Text>
        </View>
      )}
      {pending && (
        <View style={[s.inline, { marginTop: 5 }]}>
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
      {item.undo && item.status === "done" && show && (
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
  const active = inProgress(thread.status);
  const confirmed = new Set(log.map((e) => e.approval).filter(Boolean));
  return (
    <>
      <View
        style={[
          s.inline,
          { paddingHorizontal: 17, paddingVertical: 9, borderBottomWidth: 1, borderColor: c.line },
        ]}
      >
        <View style={[s.fill, { gap: 3 }]}>
          <Text numberOfLines={1} style={{ fontSize: 14, fontWeight: "600", color: c.text }}>
            {[thread.preview && "Проверка", thread.name, account?.name].filter(Boolean).join(" · ")}
          </Text>
          <State value={thread.status} label={ticketLabel(thread, ticket)} />
        </View>
        {active && (
          <Button label="Остановить" icon="square" press={stop} disabled={actions.busy} testID="agent-stop" />
        )}
      </View>
      <ScrollView
        ref={list}
        style={s.fill}
        testID="agent-timeline"
        contentContainerStyle={[s.body, { gap: 15 }]}
        onScroll={(e) => {
          const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
          follow.current = contentOffset.y + layoutMeasurement.height > contentSize.height - 70;
        }}
        scrollEventThrottle={100}
        onContentSizeChange={() => {
          if (follow.current) list.current?.scrollToEnd({ animated: false });
        }}
        keyboardShouldPersistTaps="handled"
      >
        {thread.source && <Selection source={thread.source} open={actions.open} notes={actions.notes} />}
        {ticket && (
          <Section>
            <Line
              label={"Заявка №" + ticket.id}
              detail={[ticketStates[ticket.status] ?? ticket.status, ticket.release].filter(Boolean).join(" · ")}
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
        {log
          .filter((item) => item.status !== "accepted" || !confirmed.has(item.id))
          .map((item) => (
            <TimelineEvent key={item.id} item={item} {...actions} />
          ))}
        {active && thread.status !== "waiting" && (
          <View style={s.inline}>
            <ActivityIndicator size="small" color={c.accent} />
            <Hint>
              {thread.status === "device"
                ? "Открой Doompile на выбранном устройстве"
                : statusLabel[thread.status]}
            </Hint>
          </View>
        )}
      </ScrollView>
    </>
  );
}
