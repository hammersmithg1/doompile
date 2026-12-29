import { Pressable } from "./Ui";
import { useWorkspaceView } from "./agent-screen";
import { BackLayer } from "./BackLayer";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  FlatList,
  Platform,
  StyleSheet,
  Text as NativeText,
  View,
  type TextProps,
} from "react-native";
import type { EditorProps } from "./Workspace";
import type { NotesRepository } from "./repository";
import type { Note } from "./model";
import { summarize, type NoteVersion, type VersionSummary } from "./history";
import { equal, noteDiff, versionKey } from "./merge";
import { appColors } from "./theme";
import { Icon, IconButton } from "./Ui";
import { newerVersions, type Publication } from "./sharing";

const date = new Intl.DateTimeFormat("ru", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const dateLabel = (value: string) => date.format(new Date(value));

// The pinned macOS Paragraph view excludes itself from the accessibility tree.
// Keep the same text/layout, exposing standalone copy through a labelled View.
function Text({
  children,
  accessibilityLabel,
  accessibilityRole,
  ...props
}: TextProps) {
  const label =
    accessibilityLabel ??
    (props.accessible &&
    (typeof children === "string" || typeof children === "number")
      ? String(children)
      : undefined);
  const role = accessibilityRole ?? (props.accessible ? "text" : undefined);
  if (props.accessible && Platform.OS === "macos") {
    return (
      <View
        accessible
        accessibilityRole={role}
        accessibilityLabel={label}
        style={{
          minWidth: 0,
          flexShrink: StyleSheet.flatten(props.style)?.flexShrink,
        }}
      >
        <NativeText {...props} accessible={false}>
          {children}
        </NativeText>
      </View>
    );
  }
  return (
    <NativeText {...props} accessibilityRole={role} accessibilityLabel={label}>
      {children}
    </NativeText>
  );
}

export function HistoryPanel({
  repository,
  current,
  dark,
  renderEditor,
  onClose,
  onRestore,
  publication,
  onPublish,
}: {
  repository: NotesRepository;
  current: Note;
  dark: boolean;
  renderEditor: (props: EditorProps) => ReactNode;
  onClose: () => void;
  onRestore: (version: NoteVersion) => void;
  publication?: Publication;
  onPublish?: (version?: NoteVersion) => void;
}) {
  const colors = appColors(dark);
  const [width, setWidth] = useState(0);
  const split = width >= 640;
  const local = () =>
    repository
      .localHistory(current.id)
      .filter((version) => versionKey(version.note) !== versionKey(current));
  const [versions, setVersions] = useState<VersionSummary[]>(() =>
    local().map(summarize),
  );
  const [agent, setAgent] = useState<string>();
  const [before, setBefore] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [selected, setSelected] = useState<NoteVersion | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selectionError, setSelectionError] = useState(false);
  const [diff, setDiff] = useState(false);
  const selection = useRef(0);
  const active = useRef(true);
  const selectedNote = selected?.note ?? current;
  useWorkspaceView("history", () => ({
    historical: split || previewOpen ? selected?.id : undefined,
    compare: diff,
  }));

  async function load(cursor?: number) {
    setLoading(true);
    setError(null);
    try {
      const page = await repository.history(current.id, cursor);
      if (!active.current) return;
      if (!cursor) setAgent(page.versions.find(version=>version.current)?.agent);
      const next = page.versions.filter((version) => !version.current);
      setVersions((previous) => [
        ...new Map(
          [...(cursor ? previous : []), ...next].map((version) => [
            version.id,
            version,
          ]),
        ).values(),
      ]);
      setBefore(page.before);
    } catch {
      if (active.current)
        setError(
          "Не удалось загрузить историю. Проверь подключение и повтори загрузку.",
        );
    } finally {
      if (active.current) setLoading(false);
    }
  }
  useEffect(() => {
    active.current = true;
    void load();
    return () => {
      active.current = false;
      selection.current++;
    };
  }, [repository, current.id]);

  async function select(version: Pick<VersionSummary, "id"> | null) {
    const request = ++selection.current;
    setPreviewOpen(true);
    setSelectionError(false);
    setDiff(false);
    if (!version) {
      setSelected(null);
      setSelecting(false);
      return;
    }
    setSelecting(true);
    try {
      const value = await repository.version(current.id, version.id);
      if (active.current && selection.current === request) setSelected(value);
    } catch {
      if (active.current && selection.current === request)
        setSelectionError(true);
    } finally {
      if (active.current && selection.current === request) setSelecting(false);
    }
  }
  const button = (
    label: string,
    onPress: () => void,
    testID: string,
    selected = false,
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      testID={testID}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: selected ? colors.limeSoft : "transparent",
          opacity: pressed ? 0.6 : 1,
        },
      ]}
    >
      <Text
        style={[
          styles.buttonText,
          { color: selected ? colors.accent : colors.text },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
  const changes =
    diff && !selecting && !selectionError
      ? noteDiff(current, selectedNote)
      : [];
  const textChanged = changes.some((line) => line.kind !== "same");
  const formattingChanged = !equal(current.content, selectedNote.content);
  const publicBadge = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }} testID="history-public-badge">
      <Icon name="globe2" size={14} color={colors.accent} />
      <Text style={[styles.caption, { color: colors.accent, fontWeight: "600" }]}>Публичная</Text>
    </View>
  );
  const viewingVersion = !split && previewOpen;
  const backToVersions = () => setPreviewOpen(false);
  const panel = (
    <View
      style={styles.root}
      testID="note-history-panel"
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
    >
      <View style={[styles.header, { borderBottomColor: colors.line }]}>
        {button("К заметке", onClose, "history-close")}
        <Text
          accessible
          accessibilityRole="header"
          style={[styles.heading, { color: colors.text }]}
        >
          История версий
        </Text>
      </View>
      <View
        style={[styles.content, { flexDirection: split ? "row" : "column" }]}
      >
        {(!viewingVersion || Platform.OS === "ios") && (
          <View
            pointerEvents={viewingVersion ? "none" : "auto"}
            accessibilityElementsHidden={viewingVersion}
            style={[
              styles.list,
              split ? styles.listSplit : styles.listFull,
              {
                backgroundColor: colors.background,
                borderRightColor: colors.line,
              },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={publication?.ahead === 0 ? "Текущая версия. Публичная" : "Текущая версия"}
              accessibilityState={{ selected: !selected && previewOpen }}
              testID="history-current"
              onPress={() => {
                void select(null);
              }}
              style={({ pressed }) => [
                styles.row,
                {
                  backgroundColor:
                    !selected && previewOpen ? colors.limeSoft : "transparent",
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <Text style={[styles.rowTitle, { color: colors.text }]}>
                Текущая версия
              </Text>
              <Text style={[styles.caption, { color: colors.muted }]}>
                {dateLabel(current.updatedAt)}{agent ? " · " + agent : ""}
              </Text>
              {publication?.ahead === 0 && publicBadge}
            </Pressable>
            {publication?.versionId && publication.ahead > 0 && (
              <Pressable testID="history-public" accessibilityRole="button"
                accessibilityLabel={newerVersions(publication.ahead) + ". Открыть публичную версию"}
                onPress={() => void select({ id: publication.versionId! })}
                style={({ pressed }) => [styles.row, { backgroundColor: colors.limeSoft, opacity: pressed ? 0.6 : 1 }]}>
                <Text style={[styles.rowTitle, { color: colors.text }]}>{newerVersions(publication.ahead)}</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Icon name="globe2" size={15} color={colors.accent} />
                  <Text style={[styles.caption, { color: colors.accent }]}>Открыть публичную версию</Text>
                </View>
              </Pressable>
            )}
            <FlatList
              data={versions}
              keyExtractor={(version) => version.id}
              testID="history-versions"
              contentContainerStyle={styles.listContent}
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${dateLabel(item.updatedAt)}${publication?.versionId === item.id ? ". Публичная" : ""}${item.agent ? ". " + item.agent : ""}${item.local ? ". На устройстве" : ""}${item.kind === "merge" ? ". Объединение" : ""}${item.deletedAt ? ". Удаление" : ""}. ${item.title || "Без названия"}`}
                  accessibilityState={{ selected: selected?.id === item.id }}
                  testID={`history-version-${item.id}`}
                  onPress={() => {
                    void select(item);
                  }}
                  style={({ pressed }) => [
                    styles.row,
                    {
                      backgroundColor:
                        selected?.id === item.id
                          ? colors.limeSoft
                          : "transparent",
                      opacity: pressed ? 0.65 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.rowTitle, { color: colors.text }]}>
                    {dateLabel(item.updatedAt)}{item.agent ? " · " + item.agent : ""}
                  </Text>
                  <Text
                    numberOfLines={2}
                    style={[styles.caption, { color: colors.muted }]}
                  >
                    {item.title || "Без названия"}
                  </Text>
                  {publication?.versionId === item.id && publicBadge}
                  {item.local && (
                    <Text style={[styles.caption, { color: colors.muted }]}>
                      На устройстве
                    </Text>
                  )}
                  {item.kind === "merge" && (
                    <Text style={[styles.caption, { color: colors.accent }]}>
                      Объединение правок
                    </Text>
                  )}
                  {item.deletedAt && (
                    <Text style={[styles.caption, { color: colors.danger }]}>
                      Удаление
                    </Text>
                  )}
                </Pressable>
              )}
              ListEmptyComponent={
                !loading && !error ? (
                  <Text
                    accessible
                    style={[styles.empty, { color: colors.muted }]}
                  >
                    Предыдущих версий пока нет. Здесь появятся сохранённые
                    изменения.
                  </Text>
                ) : null
              }
              ListFooterComponent={
                <View style={styles.listFooter}>
                  {loading && <ActivityIndicator color={colors.accent} />}
                  {error && (
                    <>
                      <Text
                        accessible
                        accessibilityRole="alert"
                        style={[styles.caption, { color: colors.muted }]}
                      >
                        {error}
                      </Text>
                      {button(
                        "Повторить",
                        () => {
                          void load();
                        },
                        "history-retry",
                      )}
                    </>
                  )}
                  {before !== null &&
                    !loading &&
                    button(
                      "Ранее",
                      () => {
                        void load(before);
                      },
                      "history-more",
                    )}
                </View>
              }
            />
          </View>
        )}
        {(split || previewOpen) && (
          <BackLayer background={colors.background} onBack={backToVersions} inline={split}>
          <View style={styles.preview} testID="history-preview">
            <View
              style={[styles.previewHeader, { borderBottomColor: colors.line }]}
            >
              {!split &&
                button(
                  "Все версии",
                  backToVersions,
                  "history-back",
                )}
              <Text
                accessible
                style={[styles.caption, { color: colors.muted }]}
              >
                {selected
                  ? dateLabel(selected.note.updatedAt)
                  : "Текущая версия"}
              </Text>
              {onPublish && !selecting && !selectionError && !selectedNote.deletedAt && !selectedNote.content.attrs?.trashedAt && (
                <IconButton name="globe2" colors={colors} label="Публичная ссылка" testID="history-publish"
                  active={selected ? selected.id === publication?.versionId : publication?.ahead === 0}
                  onPress={() => onPublish(selected ?? undefined)} />
              )}
            </View>
            {selecting ? (
              <View style={styles.center}>
                <ActivityIndicator color={colors.accent} />
                <Text
                  accessible
                  style={[styles.caption, { color: colors.muted }]}
                >
                  Загружаем версию…
                </Text>
              </View>
            ) : selectionError ? (
              <View style={styles.center}>
                <Text
                  accessible
                  accessibilityRole="alert"
                  style={[styles.empty, { color: colors.text }]}
                >
                  Не удалось открыть версию. Проверь подключение и выбери её ещё
                  раз.
                </Text>
                {button(
                  "Все версии",
                  backToVersions,
                  "history-selection-back",
                )}
              </View>
            ) : (
              <>
                <View style={styles.tabs}>
                  {button(
                    "Версия",
                    () => setDiff(false),
                    "history-document",
                    !diff,
                  )}
                  {button(
                    "Изменения",
                    () => setDiff(true),
                    "history-diff",
                    diff,
                  )}
                </View>
                {diff ? (
                  <View style={styles.diff}>
                    <Text
                      accessible
                      style={[styles.diffHelp, { color: colors.muted }]}
                    >
                      Относительно текущей заметки: − убрано, + добавлено в этой
                      версии.
                    </Text>
                    {!textChanged && (
                      <Text
                        accessible
                        style={[styles.diffHelp, { color: colors.text }]}
                      >
                        {formattingChanged
                          ? "Изменилось форматирование."
                          : "Текст совпадает с текущей заметкой."}
                      </Text>
                    )}
                    <FlatList
                      data={changes}
                      keyExtractor={(_item, index) => String(index)}
                      testID="history-diff-lines"
                      renderItem={({ item }) => (
                        <View
                          accessible
                          accessibilityRole="text"
                          accessibilityLabel={`${item.kind === "added" ? "Добавлено: " : item.kind === "removed" ? "Убрано: " : ""}${item.text || "Пустая строка"}`}
                          style={[
                            styles.diffLine,
                            {
                              backgroundColor:
                                item.kind === "added"
                                  ? colors.limeSoft
                                  : item.kind === "removed"
                                    ? colors.urgent
                                    : "transparent",
                            },
                          ]}
                        >
                          <Text
                            accessibilityElementsHidden
                            style={[
                              styles.diffSign,
                              {
                                color:
                                  item.kind === "added"
                                    ? colors.accent
                                    : item.kind === "removed"
                                      ? colors.danger
                                      : colors.muted,
                              },
                            ]}
                          >
                            {item.kind === "added"
                              ? "+"
                              : item.kind === "removed"
                                ? "−"
                                : " "}
                          </Text>
                          <Text
                            selectable
                            style={[styles.diffText, { color: colors.text }]}
                          >
                            {item.text || " "}
                          </Text>
                        </View>
                      )}
                    />
                  </View>
                ) : (
                  <View style={styles.document}>
                    <View style={styles.editor}>
                      {renderEditor({
                        note: selectedNote,
                        dark,
                        autoFocus: false,
                        readOnly: true,
                        onChange: () => {},
                      })}
                    </View>
                  </View>
                )}
                {selected &&
                  versionKey(selected.note) !== versionKey(current) && (
                    <View
                      style={[
                        styles.restoreFooter,
                        { borderTopColor: colors.line },
                      ]}
                    >
                      <Text
                        accessible
                        style={[styles.caption, { color: colors.muted }]}
                      >
                        Сохранится новой версией
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Восстановить версию"
                        testID="history-restore"
                        onPress={() => onRestore(selected)}
                        style={({ pressed }) => [
                          styles.restore,
                          {
                            backgroundColor: colors.lime,
                            opacity: pressed ? 0.65 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={[styles.buttonText, { color: colors.onLime }]}
                        >
                          Восстановить
                        </Text>
                      </Pressable>
                    </View>
                  )}
              </>
            )}
          </View>
          </BackLayer>
        )}
      </View>
    </View>
  );
  return <BackLayer background={colors.background} onBack={onClose} disabled={viewingVersion}>{panel}</BackLayer>;
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0 },
  header: {
    minHeight: 68,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  heading: { fontSize: 18, fontWeight: "600", flexShrink: 1 },
  content: { flex: 1, minHeight: 0, minWidth: 0 },
  button: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 7,
    justifyContent: "center",
  },
  buttonText: { fontSize: 13, fontWeight: "600" },
  list: { minHeight: 0, padding: 10 },
  listFull: { flex: 1 },
  listSplit: {
    flexGrow: 0,
    flexShrink: 0,
    width: 254,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  listContent: { paddingTop: 4, paddingBottom: 16 },
  row: { minHeight: 72, padding: 13, borderRadius: 8, gap: 5, marginBottom: 4 },
  rowTitle: { fontSize: 13, lineHeight: 19, fontWeight: "600" },
  caption: { fontSize: 12, lineHeight: 18, flexShrink: 1 },
  listFooter: { gap: 12, paddingHorizontal: 12, paddingVertical: 16 },
  empty: { fontSize: 14, lineHeight: 22, padding: 16 },
  preview: { flex: 1, minWidth: 0, minHeight: 0 },
  previewHeader: {
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
    gap: 12,
  },
  tabs: {
    flexDirection: "row",
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 8,
  },
  document: { flex: 1, minHeight: 0, paddingHorizontal: 24, paddingTop: 10 },
  editor: { flex: 1, minHeight: 0 },
  diff: { flex: 1, minHeight: 0, paddingHorizontal: 16 },
  diffHelp: { fontSize: 12, lineHeight: 18, marginBottom: 14 },
  diffLine: {
    flexDirection: "row",
    paddingVertical: 5,
    paddingHorizontal: 8,
    minHeight: 28,
  },
  diffSign: { width: 22, fontSize: 14, lineHeight: 22 },
  diffText: { flex: 1, fontSize: 14, lineHeight: 22 },
  restoreFooter: {
    minHeight: 70,
    padding: 12,
    gap: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  restore: {
    minHeight: 44,
    borderRadius: 8,
    paddingHorizontal: 16,
    justifyContent: "center",
  },
});
