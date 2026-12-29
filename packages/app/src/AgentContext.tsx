import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { Button, Field, Hint, Line, s, usePalette } from "./AgentUI";
import { Icon, Pressable, useDesktop } from "./Ui";
import type { AgentReference, ScreenView } from "./agents";
import { screenTitle } from "./agent-policy";
import type { AgentControls } from "./agent-client";
import { dateFromKey } from "./daily";

type HistoryPage = { items: AgentReference[]; cursor?: string | null };
export function ChatPicker({
  agents,
  runtime,
  used,
  choose,
  close,
}: {
  agents: AgentControls;
  runtime: string;
  used: AgentReference[];
  choose: (ref: AgentReference) => void;
  close: () => void;
}) {
  const [results, setResults] = useState<HistoryPage>();
  const [cursor, page] = useState<string>();
  const [busy, working] = useState(true);
  const [error, warn] = useState("");
  const [query, search] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    working(true);
    warn("");
    agents
      .send<HistoryPage>("bb", { id: runtime, cursor })
      .then((result) => {
        if (!live) return;
        setResults((old) => ({
          ...result,
          items: cursor
            ? [...(old?.items ?? []), ...result.items.filter((n) => !old?.items.some((o) => o.id === n.id))]
            : result.items,
        }));
      })
      .catch((e) => {
        if (live) warn(e instanceof Error ? e.message : "Не удалось открыть чаты bb.");
      })
      .finally(() => {
        if (live) working(false);
      });
    return () => {
      live = false;
    };
  }, [agents.send, runtime, cursor, attempt]);
  const rows = results?.items.filter(
    (t) => !used.some((r) => r.id === t.id) && t.label.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <View style={[s.inset, { gap: 8 }]}>
        <Hint>
          Выбери чат bb на этом сервере. В сообщение попадут до 8 последних запросов и ответов, без команд и
          вложений.
        </Hint>
        <Field
          testID="agent-bb-search"
          label="Поиск по названию"
          placeholder="Найти чат bb"
          value={query}
          onChangeText={search}
        />
      </View>
      {rows?.map((row) => (
        <Line
          key={row.id}
          icon="history"
          label={row.label}
          testID={"agent-bb-" + row.id}
          detail={
            "bb · " +
            new Date(row.revision! * 1000).toLocaleDateString("ru-RU", {
              day: "numeric",
              month: "short",
              year: "numeric",
            })
          }
          press={() => choose(row)}
        />
      ))}
      <View style={s.inset}>
        {busy ? (
          <Hint>Загружаю список…</Hint>
        ) : error ? (
          <>
            <Hint alert>{error}</Hint>
            <Button label="Повторить" press={() => retry((i) => i + 1)} />
          </>
        ) : (
          <>
            {!rows?.length && <Hint>{query ? "Нет совпадений" : "Нет других чатов bb"}</Hint>}
            {!!results?.cursor && <Button label="Показать ещё" press={() => page(results.cursor!)} />}
          </>
        )}
        <Button quiet label="Закрыть список" press={close} />
      </View>
    </>
  );
}

const icons = {
  daily: "calendar",
  tasks: "list-checks",
  notes: "list-tree",
  files: "folder",
  note: "file-text",
  profile: "settings2",
  search: "search",
  activity: "list",
  start: "layers",
  calendar: "calendar",
  people: "users",
  trash: "trash2",
  history: "history",
} as const;
export function ViewChip({
  view,
  title,
  limited,
  detach,
  maxWidth,
}: {
  view: ScreenView;
  maxWidth?: number;
  title?: string;
  limited?: boolean;
  detach: () => void;
}) {
  const c = usePalette();
  const desktop = useDesktop();
  const day = view.page === "daily" || view.page === "calendar";
  const dayLabel = day
    ? dateFromKey(view.date).toLocaleDateString("ru-RU", { day: "numeric", month: "short" })
    : undefined;
  const label =
    title || (day ? (maxWidth ? "Daily" : screenTitle(view)) + " · " + dayLabel : screenTitle(view));
  return (
    <Pressable
      testID={view.note ? "agent-attachment-" + view.note : "agent-view"}
      accessibilityRole="button"
      accessibilityLabel={"Открепить вкладку · " + label + (limited ? " · без текста" : "")}
      onPress={detach}
      style={({ pressed }) => [
        s.inline,
        {
          maxWidth,
          borderRadius: 11,
          gap: maxWidth ? 5 : 6,
          backgroundColor: c.tool,
          minHeight: desktop ? 32 : 40,
          paddingHorizontal: 10,
          opacity: pressed ? 0.6 : 1,
        },
      ]}
    >
      <Icon name={icons[view.page]} size={15} color={c.muted} />
      <Text
        numberOfLines={1}
        style={{
          color: c.text,
          fontSize: 13,
          fontWeight: "500",
          flexShrink: 1,
          maxWidth: limited ? 125 : 191,
        }}
      >
        {label}
      </Text>
      {limited && (
        <>
          <Icon name="lock-keyhole" size={12} color={c.muted} />
          {!maxWidth && <Text style={{ fontSize: 11, color: c.muted }}>без текста</Text>}
        </>
      )}
      <Icon name="x" size={14} color={c.muted} />
    </Pressable>
  );
}
export function suggestions(view?: ScreenView) {
  switch (view?.page) {
    case "note":
      return ["Собери задачи", "Сделай краткое резюме", "Проверь, что изменилось"];
    case "daily":
    case "calendar":
      return ["Собери план дня", "Подготовь к встречам", "Найди незакрытые задачи"];
    case "files":
      return ["Что в этой папке?", "Предложи порядок в файлах"];
    case "tasks":
      return ["Расставь приоритеты", "Что просрочено?"];
    case "search":
      return ["Сравни результаты", "Собери сводку"];
    case "profile":
      return ["Объясни настройки", "Проверь сочетания клавиш"];
    default:
      return ["Что ты можешь?", "Собери задачи на сегодня"];
  }
}
