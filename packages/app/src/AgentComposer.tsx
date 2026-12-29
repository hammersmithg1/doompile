import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, ScrollView, Text, TextInput, View, useWindowDimensions } from "react-native";
import { Icon, IconButton, Pressable, hint, useDesktop, webA11y } from "./Ui";
import { Button, Hint, Line, s, usePalette } from "./AgentUI";
import {
  isTextAttachment,
  maxReferences,
  rights,
  type AgentProfile,
  type AgentReference,
  type AgentRuntime,
  type Anchor,
} from "./agents";
import type { AgentControls } from "./agent-client";
import type { NoteSummary } from "./types";
import { ChatPicker, suggestions, ViewChip } from "./AgentContext";
import { useAttachedScreen } from "./agent-screen";
import { codexHistory } from "./agent-policy";
import type { ScreenView } from "./agents";
import { uuid } from "./model";

export type Draft = {
  value: string;
  refs: AgentReference[];
  detached?: string;
  detachView?: boolean;
  dropSelection?: boolean;
  requestId: string;
};
const fresh = (): Draft => ({ value: "", refs: [], requestId: uuid() });
type Form = {
  agents: AgentControls;
  notes: NoteSummary[];
  currentNote?: NoteSummary;
  source?: Anchor;
  draftKey: string;
  panelHeight: number;
  profile?: AgentProfile;
  account?: AgentRuntime;
  placeholder: string;
  scope?: string;
  busy: boolean;
  disabled: boolean;
  context: boolean;
  onSend: (draft: Draft, refs: AgentReference[], source?: Anchor, view?: ScreenView) => Promise<void>;
  run: (work: () => Promise<void>) => void;
  actions?: ReactNode;
  subscriptions?: ReactNode;
  access?: () => void;
  suggest?: boolean;
  setup?: () => void;
};
type Menu = "actions" | "subscriptions" | "bb";
const noteRef = (n: NoteSummary): AgentReference => ({
  id: n.id,
  kind: n.person ? "person" : "note",
  label: n.title.trim() || n.dailyDate || "Без названия",
});
const normalize = (value: string) => value.toLowerCase().replace(/ё/g, "е");
const mark = (value: string, at: number) => {
  const m = /(?:^|\s)@([^@\n]{0,80})$/.exec(value.slice(0, at));
  return m ? { start: at - m[1].length - 1, end: at, query: normalize(m[1].trim()) } : null;
};
const kindName = { note: "Заметка", person: "Человек", file: "Файл", bb: "Чат bb" };
const kindIcon = { note: "file-text", person: "user", file: "file", bb: "history" } as const;
export function Composer(props: Form) {
  const {
    agents,
    notes,
    currentNote,
    source,
    draftKey,
    account,
    profile,
    context,
    run,
    busy,
    disabled,
    placeholder,
    scope,
  } = props;
  const drafts = agents.drafts.current;
  const [draft, setDraft] = useState<Draft>(() => drafts.get(draftKey) ?? fresh());
  const [menu, open] = useState<Menu>();
  const [files, received] = useState<AgentReference[]>();
  const [fileError, failed] = useState(false);
  const [caret, move] = useState(draft.value.length);
  const [ignore, hide] = useState(false);
  const [focus, setFocus] = useState(false);
  const [index, highlight] = useState(0);
  const [height, setHeight] = useState(48);
  const [expanded, expand] = useState(false);
  const [cursor, setCursor] = useState<number>();
  const input = useRef<TextInput>(null);
  const attachments = useRef<ScrollView>(null);
  const [rack, measureRack] = useState(0);
  const revealNew = useRef(false);
  const c = usePalette(),
    desktop = useDesktop();
  const window = useWindowDimensions();
  const size = desktop ? 32 : 42;
  const update = (patch: Partial<Draft>) => {
    const next = { ...draft, ...patch, requestId: uuid() };
    if (drafts.size >= 30 && !drafts.has(draftKey)) drafts.delete(drafts.keys().next().value!);
    drafts.set(draftKey, next);
    setDraft(next);
  };
  const selection = !draft.dropSelection ? source : undefined;
  const tree = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const reported = useAttachedScreen(agents.workspace);
  const showScreen = context && !source && !!profile?.workspace && !draft.detachView;
  const screen = showScreen ? reported : undefined;
  const history = context && codexHistory(account);
  const mode = (id: string) =>
    profile && (profile.workspace || profile.rules.length) ? rights(profile, tree, id).read : "allow";
  // A quotation is narrower than its parent. Include the whole page only when
  // the owner picked it too. Detaching a note applies to this message.
  const suggested =
    context &&
    !profile?.workspace &&
    !source &&
    currentNote &&
    draft.detached !== currentNote.id &&
    mode(currentNote.id) !== "deny" &&
    draft.refs.length < maxReferences &&
    !draft.refs.some((r) => r.id === currentNote.id)
      ? noteRef(currentNote)
      : undefined;
  const refs = context ? (suggested ? [suggested, ...draft.refs] : draft.refs) : [];
  const pair = refs.length + (screen ? 1 : 0) === 2;
  const chipLimit = pair ? Math.max(104, Math.floor(((rack || 300) - 8) / 2)) : undefined;
  const limited =
    screen &&
    (screen.note
      ? mode(screen.note) !== "allow"
      : screen.page === "files"
        ? !profile?.workspace?.files.read
        : screen.page === "daily" || screen.page === "calendar"
          ? profile?.workspace?.daily.read !== "allow"
          : false);
  const mention = context && !ignore && !menu ? mark(draft.value, caret) : null;
  useEffect(() => {
    if (!mention || !agents.online) return;
    let live = true;
    failed(false);
    agents.send<AgentReference[]>("files").then(
      (f) => {
        if (live) received(f);
      },
      () => {
        if (live) failed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [!!mention, agents.send, agents.online]);
  useEffect(() => {
    highlight(0);
  }, [mention?.query]);
  const candidates = useMemo(() => {
    if (!mention) return [];
    const q = mention.query,
      used = new Set(refs.map((r) => r.id));
    const byKind = (items: AgentReference[]) =>
      items
        .filter((r) => !used.has(r.id) && normalize(r.label).includes(q))
        .sort((a, b) => Number(normalize(b.label).startsWith(q)) - Number(normalize(a.label).startsWith(q)));
    if (screen?.note) used.add(screen.note);
    const list = byKind(notes.map(noteRef)).filter((n) => mode(n.id) !== "deny");
    const people = list.filter((r) => r.kind === "person"),
      pages = list.filter((r) => r.kind === "note");
    const results: AgentReference[] = [],
      media = byKind(files ?? []);
    for (let i = 0; i < 30; i++)
      for (const items of [pages, people, media]) if (items[i]) results.push(items[i]);
    return results.slice(0, 30);
  }, [notes, profile, mention?.query, files, draft.refs, suggested?.id, screen?.note]);
  const place = (n: number) => {
    move(n);
    setCursor(n);
    requestAnimationFrame(() => {
      input.current?.focus();
      setCursor(undefined);
    });
  };
  const add = (r: AgentReference) => {
    if (refs.length >= maxReferences) return;
    const token = mention ?? (menu === "bb" && !ignore ? mark(draft.value, caret) : null);
    revealNew.current = true;
    update({
      refs: [...draft.refs, r],
      value: token ? draft.value.slice(0, token.start) + draft.value.slice(token.end) : draft.value,
    });
    open(undefined);
    place(token?.start ?? caret);
    hide(true);
  };
  const chats = () => open("bb");
  const pick = () => {
    const before = draft.value.slice(0, caret);
    const insert = (!before || /\s$/.test(before) ? "" : " ") + "@";
    update({ value: before + insert + draft.value.slice(caret) });
    open(undefined);
    hide(false);
    place(caret + insert.length);
  };
  useEffect(() => open(undefined), [account?.id, scope]);
  const toggle = (key: Menu) => {
    hide(true);
    open(key === menu ? undefined : key);
  };
  const wrongProvider = refs.some((r) => r.kind === "bb") && !history;
  const blocked =
    wrongProvider ||
    refs.some((r) => (r.kind === "person" || r.kind === "note") && mode(r.id) === "deny") ||
    (!!selection && mode(selection.id) === "deny");
  const locked = blocked || disabled || busy || !draft.value.trim() || !!mention;
  const send = () => {
    if (locked) return;
    run(async () => {
      // Resolve the cursor when sending, not when the panel was opened.
      await props.onSend(draft, refs, selection, showScreen ? agents.workspace.read() : undefined);
      drafts.delete(draftKey);
      setDraft(fresh());
      move(0);
      setHeight(48);
      open(undefined);
    });
  };
  const key = (
    e: { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; isComposing?: boolean },
    prevent: () => void,
  ) => {
    if (e.isComposing) return;
    if (e.key === "Escape" && (menu || mention)) {
      prevent();
      hide(true);
      open(undefined);
      return;
    }
    if (mention && candidates.length && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      prevent();
      highlight((prev) => (prev + (e.key === "ArrowUp" ? -1 : 1) + candidates.length) % candidates.length);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      if (mention && candidates[index]) {
        prevent();
        add(candidates[index]);
      } else if ((e.metaKey || e.ctrlKey || desktop) && !locked) {
        prevent();
        send();
      }
    }
  };
  const chip = (name: string, action: () => void, testID: string, prefix?: ReactNode, emphasize = false) => (
    <Pressable
      testID={testID}
      accessibilityLabel={name}
      accessibilityRole="button"
      onPress={action}
      {...hint(name)}
      style={({ pressed }) => [
        s.inline,
        {
          minHeight: size,
          maxWidth: "66%",
          flexShrink: 1,
          gap: 5,
          paddingHorizontal: 7,
          borderRadius: 9,
          opacity: pressed ? 0.65 : 1,
          backgroundColor: emphasize ? c.limeSoft : "transparent",
        },
      ]}
    >
      {prefix}
      <Text
        numberOfLines={1}
        style={{
          color: emphasize ? c.accent : c.muted,
          fontSize: desktop ? 13 : 14,
          fontWeight: "500",
          flexShrink: 1,
        }}
      >
        {name}
      </Text>
      <View style={{ transform: [{ rotate: testID === "agent-setup" ? "0deg" : "90deg" }] }}>
        <Icon name="chevron-right" color={c.muted} size={13} />
      </View>
    </Pressable>
  );
  // The iOS keyboard resizes the panel independently of the screen.
  const available = props.panelHeight || window.height;
  const compact = !desktop && available < 520;
  const maxListHeight = Math.max(
    64,
    Math.min(248, available - 235 - (refs.length || screen ? 42 : 0) - (selection ? 52 : 0)),
  );
  const list = useRef<ScrollView>(null);
  useEffect(() => {
    list.current?.scrollTo({ y: Math.max(0, index - 2) * 46, animated: false });
  }, [index]);
  return (
    <View
      collapsable={Platform.OS !== "ios"}
      style={{
        flexShrink: 1,
        paddingHorizontal: desktop ? 14 : 16,
        paddingTop: 6,
        paddingBottom: desktop ? 15 : 12,
        backgroundColor: c.background,
        gap: 6,
      }}
    >
      {blocked && (
        <Hint alert>
          {wrongProvider
            ? "Для чатов bb выбери основной Codex или открепи чат."
            : "Нет доступа к вложению. Открепи его или разреши чтение."}
        </Hint>
      )}
      {(menu || mention) && (
        <ScrollView
          key={menu ?? "mention"}
          ref={list}
          testID="agent-picker"
          keyboardShouldPersistTaps="always"
          style={{
            maxHeight: maxListHeight,
            flexShrink: 1,
            flexGrow: 0,
            borderRadius: 14,
            backgroundColor: c.surface,
            borderWidth: 1,
            borderColor: c.line,
          }}
          contentContainerStyle={{ paddingVertical: 4 }}
        >
          {menu === "bb" && history && account ? (
            <ChatPicker
              agents={agents}
              runtime={account.id}
              used={refs}
              choose={add}
              close={() => {
                open(undefined);
                hide(true);
              }}
            />
          ) : mention ? (
            <>
              {history &&
                refs.length < maxReferences &&
                (!mention.query || "bb".startsWith(mention.query)) && (
                  <Line icon="history" label="Чаты bb" testID="agent-at-bb" press={chats} />
                )}
              {refs.length >= maxReferences ? (
                <View style={s.inset}>
                  <Hint>Можно прикрепить до {maxReferences} объектов.</Hint>
                </View>
              ) : (
                candidates.map((r, i) => (
                  <Pressable
                    key={r.kind + r.id}
                    testID={"agent-mention-" + r.id}
                    accessibilityRole="button"
                    accessibilityLabel={kindName[r.kind] + " · " + r.label}
                    onPress={() => add(r)}
                    style={({ pressed }) => [
                      s.inline,
                      {
                        paddingHorizontal: 13,
                        gap: 10,
                        height: 46,
                        backgroundColor: pressed
                          ? c.tool
                          : desktop && i === index
                            ? c.limeSoft
                            : "transparent",
                      },
                    ]}
                  >
                    <Icon name={kindIcon[r.kind]} color={c.muted} size={18} />
                    <Text numberOfLines={1} style={{ flex: 1, fontSize: 15, color: c.text }}>
                      {r.label}
                    </Text>
                    <Text style={{ color: c.muted, fontSize: 12 }}>
                      {r.kind === "file" && !isTextAttachment(r.label)
                        ? "Описание"
                        : r.kind !== "file" && mode(r.id) === "ask"
                          ? "Запрос"
                          : kindName[r.kind]}
                    </Text>
                  </Pressable>
                ))
              )}
              {!candidates.length && refs.length < maxReferences && (
                <View style={s.inset}>
                  <Hint>{files || fileError || !agents.online ? "Нет подходящих вложений" : "Ищу…"}</Hint>
                </View>
              )}
              {fileError && (
                <View style={s.inset}>
                  <Hint>Файлы недоступны</Hint>
                </View>
              )}
              <Line label="Закрыть список" last press={() => hide(true)} />
            </>
          ) : menu === "actions" ? (
            <>
              {context && (
                <Line
                  label="Заметка, человек или файл"
                  detail="Введи @ и часть названия"
                  icon="paperclip"
                  testID="agent-attach"
                  press={pick}
                />
              )}
              {history && refs.length < maxReferences && (
                <Line
                  label="Чаты bb"
                  icon="history"
                  testID="agent-bb"
                  detail="Выбрать обсуждение из Codex"
                  press={chats}
                />
              )}
              {context && draft.detachView && reported && !source && (
                <Line
                  label="Прикрепить вкладку"
                  icon="layers"
                  testID="agent-attach-screen"
                  press={() => {
                    update({ detachView: false });
                    open(undefined);
                  }}
                />
              )}
              {props.actions}
            </>
          ) : menu === "subscriptions" ? (
            props.subscriptions
          ) : null}
        </ScrollView>
      )}
      {(selection || (props.suggest && context && !compact && account)) &&
        !draft.value &&
        !menu &&
        !mention && (
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            showsHorizontalScrollIndicator={false}
            style={{ flexGrow: 0, maxHeight: 46 }}
            contentContainerStyle={{ gap: 6 }}
          >
            {(selection ? ["Делай", "Перепиши короче", "Выдели задачи"] : suggestions(screen)).map(
              (value) => (
                <Button
                  key={value}
                  label={value}
                  press={() => {
                    update({ value });
                    move(value.length);
                  }}
                />
              ),
            )}
          </ScrollView>
        )}
      <View
        style={{
          backgroundColor: c.surface,
          borderRadius: 20,
          borderWidth: 1,
          borderColor: focus ? c.muted : c.line,
          padding: 7,
          gap: 3,
        }}
      >
        {!!selection && (
          <View
            testID="agent-selection"
            style={[s.inline, { borderRadius: 13, backgroundColor: c.tool, paddingLeft: 11, minHeight: 52 }]}
          >
            <Icon name="quote" size={16} color={c.accent} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={expanded ? "Свернуть выделение" : "Показать выделение"}
              onPress={() => expand(!expanded)}
              style={s.fill}
            >
              <Text numberOfLines={1} style={{ fontWeight: "600", color: c.text, fontSize: 13 }}>
                {tree.get(selection.id)?.title || "Выделенный фрагмент"}
              </Text>
              <Text
                numberOfLines={expanded && !compact ? 4 : 1}
                style={{ color: c.muted, fontSize: 13, lineHeight: 17 }}
              >
                {selection.text}
              </Text>
            </Pressable>
            <IconButton
              name="x"
              size={16}
              label="Открепить выделение"
              testID="agent-detach-selection"
              colors={c}
              onPress={() => {
                update({ dropSelection: true });
                agents.setAnchor(undefined);
              }}
            />
          </View>
        )}
        {(!!refs.length || screen) && (
          <ScrollView
            ref={attachments}
            onLayout={(e) => measureRack(Math.floor(e.nativeEvent.layout.width))}
            onContentSizeChange={() => {
              if (!revealNew.current) return;
              revealNew.current = false;
              attachments.current?.scrollToEnd({ animated: false });
            }}
            horizontal
            keyboardShouldPersistTaps="handled"
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 6 }}
            style={{ flexGrow: 0, maxHeight: 42 }}
          >
            {screen && (
              <ViewChip
                maxWidth={chipLimit}
                view={screen}
                title={screen.note ? tree.get(screen.note)?.title : undefined}
                limited={limited}
                detach={() => update({ detachView: true })}
              />
            )}
            {refs.map((ref) => (
              <Pressable
                key={ref.id}
                testID={"agent-attachment-" + ref.id}
                accessibilityRole="button"
                accessibilityLabel={"Открепить · " + ref.label}
                onPress={() =>
                  update({
                    refs: draft.refs.filter((r) => r.id !== ref.id),
                    detached: currentNote?.id === ref.id ? ref.id : draft.detached,
                  })
                }
                style={({ pressed }) => [
                  s.inline,
                  {
                    backgroundColor: c.tool,
                    maxWidth: chipLimit,
                    gap: pair ? 5 : 7,
                    borderRadius: 11,
                    minHeight: desktop ? 32 : 40,
                    paddingHorizontal: 10,
                    opacity: pressed ? 0.55 : 1,
                  },
                ]}
              >
                <Icon name={kindIcon[ref.kind]} color={c.muted} size={15} />
                <Text
                  style={{ fontSize: 13, fontWeight: "500", color: c.text, flexShrink: 1, maxWidth: 183 }}
                  numberOfLines={1}
                >
                  {ref.label}
                </Text>
                {!pair && ref.kind === "file" && !isTextAttachment(ref.label) && (
                  <Text style={{ fontSize: 11, color: c.muted }}>описание</Text>
                )}
                {ref.kind !== "file" && ref.kind !== "bb" && mode(ref.id) === "ask" && (
                  <Icon name="lock-keyhole" color={c.muted} size={12} />
                )}
                <Icon name="x" color={c.muted} size={14} />
              </Pressable>
            ))}
          </ScrollView>
        )}
        <TextInput
          testID="agent-message"
          ref={input}
          accessibilityLabel={placeholder}
          placeholder={placeholder}
          placeholderTextColor={c.muted}
          multiline
          editable={!busy}
          value={draft.value}
          maxLength={16000}
          selection={cursor === undefined ? undefined : { start: cursor, end: cursor }}
          onFocus={() => {
            setFocus(true);
            open(undefined);
          }}
          onBlur={() => setFocus(false)}
          onSelectionChange={(e) => move(e.nativeEvent.selection.end)}
          onContentSizeChange={(e) => setHeight(e.nativeEvent.contentSize.height)}
          onChangeText={(value) => {
            const delta = value.length - draft.value.length;
            move(Math.min(value.length, Math.max(0, caret + delta)));
            hide(false);
            open(undefined);
            update({ value });
          }}
          {...(Platform.OS === "macos"
            ? {
                enableFocusRing: false,
                keyDownEvents: [{ key: "Enter" }, { key: "Escape" }],
                onKeyDown: ({ nativeEvent }: { nativeEvent: { key: string; shiftKey?: boolean } }) =>
                  key(nativeEvent, () => {}),
              }
            : {
                onKeyPress: (e) =>
                  key(e.nativeEvent, () => {
                    e.preventDefault();
                    e.stopPropagation();
                  }),
              })}
          style={{
            color: c.text,
            fontSize: desktop ? 15 : 17,
            lineHeight: desktop ? 21 : 23,
            backgroundColor: "transparent",
            height: Math.max(compact ? 42 : desktop ? 54 : 62, Math.min(compact ? 72 : 132, height)),
            paddingHorizontal: 8,
            paddingVertical: 7,
            textAlignVertical: "top",
            borderWidth: 0,
            ...(Platform.OS === "web" ? { outlineWidth: 0 } : {}),
          }}
        />
        <View style={[s.inline, { gap: 2 }]}>
          {(context || props.actions) && (
            <IconButton
              testID="agent-plus"
              name={menu === "actions" ? "x" : "plus"}
              label="Добавить"
              colors={c}
              keepTextFocus
              active={menu === "actions"}
              onPress={() => toggle("actions")}
              size={21}
            />
          )}
          {props.subscriptions ? (
            chip(
              account?.name ?? (props.setup ? "Подключить" : "Без разбора"),
              props.setup ?? (() => toggle("subscriptions")),
              "agent-account",
              undefined,
              menu === "subscriptions",
            )
          ) : (
            <Text numberOfLines={1} style={{ color: c.muted, fontSize: 13, flexShrink: 1, paddingLeft: 5 }}>
              {account?.name ?? (context ? "" : "Обращение")}
            </Text>
          )}
          <View style={s.fill} />
          <Pressable
            testID="agent-send"
            accessibilityLabel="Отправить"
            accessibilityRole="button"
            disabled={locked}
            onPress={send}
            {...webA11y({ disabled: locked })}
            accessibilityState={{ disabled: locked }}
            style={({ pressed }) => ({
              width: size,
              height: size,
              backgroundColor: locked ? c.tool : c.lime,
              opacity: pressed ? 0.7 : 1,
              borderRadius: size / 2,
              alignItems: "center",
              justifyContent: "center",
            })}
          >
            <Icon name="arrow-up" color={locked ? c.muted : c.onLime} size={20} />
          </Pressable>
        </View>
      </View>
      {props.access && scope && (
        <View style={[s.inline, { justifyContent: "space-between" }]}>
          {chip(
            profile ? scope : "Выбрать доступ",
            props.access,
            "agent-setup",
            <Icon name="lock-keyhole" size={14} color={!profile || limited ? c.accent : c.muted} />,
            !profile || !!limited,
          )}
          {desktop && context && (
            <Pressable
              testID="agent-add-mention"
              accessibilityRole="button"
              accessibilityLabel="Прикрепить через @"
              onPress={pick}
              style={({ pressed }) => ({
                padding: 7,
                borderRadius: 8,
                backgroundColor: pressed ? c.tool : "transparent",
              })}
            >
              <Text style={{ color: c.muted, fontSize: 12 }}>@ Добавить</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}
