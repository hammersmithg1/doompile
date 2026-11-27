import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Image,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type ViewStyle,
} from "react-native";
import brand from "../../design/brand.json";
import { defaultBrandSource, wordmarkSource } from "./branding";
import {
  appColors,
  appLayout,
  useAppColorScheme,
  type AppColors,
} from "./theme";
import type { DoompileAppProps, NoteSummary, SaveStatus } from "./types";

const dateFormat = new Intl.DateTimeFormat("ru", {
  day: "numeric",
  month: "short",
});
type InteractionState = { pressed: boolean; hovered?: boolean };

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? dateFormat.format(date).replace(/\.$/, "")
    : "";
}

function noteTitle(note: NoteSummary): string {
  return note.title.trim() || "Без названия";
}

function Glyph({
  kind,
  color,
  size = 20,
}: {
  kind: "plus" | "back" | "check";
  color: string;
  size?: number;
}) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size }}
    >
      {kind === "plus" ? (
        <>
          <View
            style={{
              position: "absolute",
              left: 3,
              right: 3,
              top: size / 2 - 1,
              height: 2,
              borderRadius: 1,
              backgroundColor: color,
            }}
          />
          <View
            style={{
              position: "absolute",
              top: 3,
              bottom: 3,
              left: size / 2 - 1,
              width: 2,
              borderRadius: 1,
              backgroundColor: color,
            }}
          />
        </>
      ) : kind === "back" ? (
        <>
          <View
            style={{
              position: "absolute",
              left: 3,
              top: size / 2 - 1,
              right: 2,
              height: 1.75,
              backgroundColor: color,
            }}
          />
          <View
            style={{
              position: "absolute",
              left: 3,
              top: size / 2 - 5.5,
              width: 10,
              height: 10,
              borderLeftWidth: 1.75,
              borderBottomWidth: 1.75,
              borderColor: color,
              transform: [{ rotate: "45deg" }],
            }}
          />
        </>
      ) : (
        <View
          style={{
            position: "absolute",
            left: 4,
            top: 4,
            width: 7,
            height: 12,
            borderRightWidth: 1.75,
            borderBottomWidth: 1.75,
            borderColor: color,
            transform: [{ rotate: "45deg" }],
          }}
        />
      )}
    </View>
  );
}

function Status({
  status,
  label,
  colors,
}: {
  status?: SaveStatus;
  label?: string;
  colors: AppColors;
}) {
  const text =
    label ??
    (status === "saving"
      ? "Сохраняем…"
      : status === "saved"
        ? "Сохранено на устройстве"
        : status === "offline"
          ? "Сохранено на устройстве · ожидает отправки"
          : status === "error"
            ? "Не удалось сохранить"
            : "");
  if (!text) return <View />;
  const color = status === "error" ? colors.danger : colors.muted;
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={text}
      accessibilityLiveRegion="polite"
      testID="save-status"
      style={styles.status}
    >
      {status === "saving" ? (
        <ActivityIndicator size="small" color={colors.muted} />
      ) : status === "saved" ? (
        <Glyph kind="check" size={15} color={colors.accent} />
      ) : (
        <View style={[styles.statusDot, { backgroundColor: color }]} />
      )}
      <Text numberOfLines={1} style={[styles.statusText, { color }]}>
        {text}
      </Text>
    </View>
  );
}

function CreateButton({
  onPress,
  colors,
  compact = false,
  disabled = false,
}: {
  onPress: () => void;
  colors: AppColors;
  compact?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Новая заметка"
      accessibilityState={{ disabled }}
      disabled={disabled}
      testID="create-note"
      onPress={onPress}
      style={({ pressed, hovered }: InteractionState) => [
        styles.createButton,
        compact && styles.createButtonCompact,
        {
          backgroundColor: colors.lime,
          opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
        },
        hovered && styles.hovered,
      ]}
    >
      <Glyph kind="plus" color={colors.onLime} />
      {!compact && (
        <Text style={[styles.createButtonText, { color: colors.onLime }]}>
          Новая заметка
        </Text>
      )}
    </Pressable>
  );
}

function NoteRow({
  note,
  selected,
  onPress,
  colors,
  touch,
}: {
  note: NoteSummary;
  selected: boolean;
  onPress: () => void;
  colors: AppColors;
  touch: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${noteTitle(note)}${note.preview?.trim() ? `. ${note.preview.trim().slice(0, 160)}` : ""}`}
      accessibilityState={{ selected }}
      testID={`note-${note.id}`}
      onPress={onPress}
      style={({ pressed, hovered }: InteractionState) => [
        styles.noteRow,
        {
          backgroundColor: selected
            ? colors.surface
            : pressed || hovered
              ? colors.background
              : "transparent",
          borderColor: selected ? colors.line : "transparent",
        },
      ]}
    >
      <View style={styles.noteRowHeading}>
        <Text
          numberOfLines={1}
          style={[
            styles.noteRowTitle,
            touch && styles.noteRowTitleTouch,
            { color: colors.text },
          ]}
        >
          {noteTitle(note)}
        </Text>
        {selected && (
          <View
            style={[styles.selectedDot, { backgroundColor: colors.accent }]}
          />
        )}
      </View>
      <Text
        numberOfLines={2}
        style={[
          styles.notePreview,
          touch && styles.notePreviewTouch,
          { color: colors.muted },
        ]}
      >
        {note.preview?.trim() || "Пустая заметка"}
      </Text>
      <Text style={[styles.noteDate, { color: colors.muted }]}>
        {formatDate(note.updatedAt)}
      </Text>
    </Pressable>
  );
}

function NoteTitle({
  note,
  colors,
  touch,
  onChange,
  maxHeight,
}: {
  note: NoteSummary;
  colors: AppColors;
  touch: boolean;
  onChange: (title: string) => void;
  maxHeight: number;
}) {
  const [contentHeight, setContentHeight] = useState(64);
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const input = useRef<TextInput>(null);
  useLayoutEffect(() => {
    if (Platform.OS !== "web" || !input.current) return;
    // A textarea's scrollHeight includes its visible height. Measure at the
    // natural size so a shorter title can shrink as well as grow.
    const element = input.current as unknown as HTMLTextAreaElement;
    const previousHeight = element.style.height;
    element.style.height = "0px";
    setContentHeight(element.scrollHeight);
    element.style.height = previousHeight;
  }, [note.title, measuredWidth, touch]);
  return (
    <TextInput
      ref={input}
      value={note.title}
      onChangeText={onChange}
      onLayout={({ nativeEvent }) => setMeasuredWidth(nativeEvent.layout.width)}
      onContentSizeChange={({ nativeEvent }) => {
        if (Platform.OS !== "web")
          setContentHeight(nativeEvent.contentSize.height);
      }}
      onBlur={() => {
        if (Platform.OS === "web" && input.current)
          (input.current as unknown as HTMLTextAreaElement).scrollTop = 0;
      }}
      placeholder="Без названия"
      placeholderTextColor={colors.muted}
      accessibilityLabel="Название заметки"
      testID="note-title"
      maxLength={300}
      multiline
      scrollEnabled
      style={[
        styles.documentTitle,
        { color: colors.text },
        touch && styles.documentTitleMobile,
        { height: Math.max(64, Math.min(maxHeight, contentHeight)), maxHeight },
      ]}
    />
  );
}

export function DoompileApp(props: DoompileAppProps) {
  const systemDark = useAppColorScheme() === "dark";
  const dark = props.dark ?? systemDark;
  const colors = useMemo(() => appColors(dark), [dark]);
  const { width } = useWindowDimensions();
  const split = width >= appLayout.splitAt;
  const [mobileEditorOpen, setMobileEditorOpen] = useState(
    Boolean(props.selectedNote),
  );
  const [freshNote, setFreshNote] = useState(false);
  const [documentHeight, setDocumentHeight] = useState(0);
  const source = props.brandImageSource ?? defaultBrandSource();

  useEffect(() => {
    setMobileEditorOpen(Boolean(props.selectedNote));
  }, [props.selectedNote?.id]);

  function createNote() {
    setFreshNote(true);
    props.onCreate();
  }

  function selectNote(id: string) {
    setFreshNote(false);
    setMobileEditorOpen(true);
    props.onSelect(id);
  }

  const showList = split || !mobileEditorOpen || !props.selectedNote;
  const showEditor = split || (mobileEditorOpen && props.selectedNote);
  const selected = props.selectedNote;
  // Leave room for the tools and text when a keyboard shrinks the document.
  const titleMaxHeight = Math.max(
    64,
    Math.min(180, documentHeight ? Math.floor(documentHeight / 3) : 180),
  );

  return (
    <View
      style={[styles.root, { backgroundColor: colors.background }]}
      testID="doompile-app"
    >
      <View style={styles.workspace}>
        {showList && (
          <View
            style={[
              styles.sidebar,
              split ? styles.sidebarSplit : styles.sidebarFull,
              {
                backgroundColor: split ? colors.sidebar : colors.background,
                borderRightColor: colors.line,
                borderRightWidth: split ? StyleSheet.hairlineWidth : 0,
              },
            ]}
          >
            <View style={styles.brandRow}>
              <Image
                source={source}
                style={styles.brandIcon}
                accessibilityLabel=""
              />
              <Image
                source={wordmarkSource()}
                accessibilityLabel={brand.name}
                resizeMode="contain"
                style={[styles.brandWordmark, { tintColor: colors.text }]}
              />
            </View>
            <View style={styles.listHeading}>
              <Text
                accessibilityRole="header"
                style={[styles.listTitle, { color: colors.text }]}
              >
                Заметки
              </Text>
              <Text style={[styles.listCount, { color: colors.muted }]}>
                {props.notes.length}
              </Text>
            </View>
            <View style={styles.createContainer}>
              <CreateButton
                onPress={createNote}
                colors={colors}
                disabled={props.loading}
              />
            </View>
            {props.loading ? (
              <View style={[styles.listEmpty, { flex: 1 }]}>
                <ActivityIndicator color={colors.accent} />
                <Text style={[styles.emptyBody, { color: colors.muted }]}>
                  Загружаем заметки…
                </Text>
              </View>
            ) : (
              <FlatList
                data={props.notes}
                keyExtractor={(note) => note.id}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={[
                  styles.noteList,
                  !props.notes.length && styles.emptyList,
                ]}
                renderItem={({ item }) => (
                  <NoteRow
                    note={item}
                    selected={item.id === selected?.id}
                    onPress={() => selectNote(item.id)}
                    colors={colors}
                    touch={!split}
                  />
                )}
                ListEmptyComponent={
                  <View style={styles.listEmpty}>
                    <Text
                      style={[styles.listEmptyTitle, { color: colors.text }]}
                    >
                      Пока пусто. Ненадолго.
                    </Text>
                    <Text style={[styles.emptyBody, { color: colors.muted }]}>
                      Добавь первую заметку.{"\n"}Всё начинается с одной мысли.
                    </Text>
                  </View>
                }
                testID="notes-list"
              />
            )}
            <View
              style={[styles.sidebarFooter, { borderTopColor: colors.line }]}
            >
              {!selected && props.saveStatus && props.saveStatus !== "saved" ? (
                <Status
                  status={props.saveStatus}
                  label={
                    props.saveStatus === "offline"
                      ? "Ожидает синхронизации"
                      : props.statusLabel
                  }
                  colors={colors}
                />
              ) : (
                <Text style={[styles.motto, { color: colors.muted }]}>
                  {brand.copy.motto}
                </Text>
              )}
              {props.onThemeChange && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    dark ? "Включить светлую тему" : "Включить тёмную тему"
                  }
                  onPress={() => props.onThemeChange?.(!dark)}
                  style={({ pressed }) => [
                    styles.themeButton,
                    { opacity: pressed ? 0.5 : 1 },
                  ]}
                >
                  <Text style={[styles.themeText, { color: colors.muted }]}>
                    {dark ? "Светлая тема" : "Тёмная тема"}
                  </Text>
                </Pressable>
              )}
            </View>
          </View>
        )}
        {showEditor && (
          <View
            style={[styles.editorPane, { backgroundColor: colors.surface }]}
          >
            {selected ? (
              props.renderHistory ? (
                props.renderHistory({ dark })
              ) : (
                <>
                  <View
                    style={[
                      styles.editorTopbar,
                      { borderBottomColor: colors.line },
                    ]}
                  >
                    <View style={styles.editorTopbarLeft}>
                      {!split && (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel="К списку заметок"
                          testID="back-to-notes"
                          onPress={() => {
                            setMobileEditorOpen(false);
                            props.onSelect(null);
                          }}
                          style={({ pressed }) => [
                            styles.backButton,
                            { opacity: pressed ? 0.5 : 1 },
                          ]}
                        >
                          <Glyph kind="back" color={colors.text} />
                          <Text
                            style={[styles.backText, { color: colors.text }]}
                          >
                            Заметки
                          </Text>
                        </Pressable>
                      )}
                      {split && (
                        <Text
                          style={[
                            styles.editorSectionLabel,
                            { color: colors.muted },
                          ]}
                        >
                          Заметка
                        </Text>
                      )}
                      {split && (
                        <Status
                          status={props.saveStatus}
                          label={props.statusLabel}
                          colors={colors}
                        />
                      )}
                    </View>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 2,
                      }}
                    >
                      {props.onHistory && (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel="История версий"
                          testID="note-history"
                          onPress={() => {
                            Keyboard.dismiss();
                            setFreshNote(false);
                            props.onHistory?.();
                          }}
                          style={({ pressed }) => [
                            styles.deleteButton,
                            { opacity: pressed ? 0.5 : 1 },
                          ]}
                        >
                          <Text
                            style={[styles.deleteText, { color: colors.text }]}
                          >
                            История
                          </Text>
                        </Pressable>
                      )}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Удалить заметку"
                        testID="delete-note"
                        onPress={() => props.onDelete(selected.id)}
                        style={({ pressed, hovered }: InteractionState) => [
                          styles.deleteButton,
                          {
                            opacity: pressed ? 0.5 : 1,
                            backgroundColor: hovered
                              ? colors.urgent
                              : "transparent",
                          },
                        ]}
                      >
                        <Text
                          style={[styles.deleteText, { color: colors.danger }]}
                        >
                          Удалить
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                  {!split && (
                    <View style={styles.mobileStatus}>
                      <Status
                        status={props.saveStatus}
                        label={props.statusLabel}
                        colors={colors}
                      />
                    </View>
                  )}
                  <View
                    onLayout={({ nativeEvent }) =>
                      setDocumentHeight(nativeEvent.layout.height)
                    }
                    style={[
                      styles.document,
                      !split && styles.documentMobile,
                      { maxWidth: appLayout.contentWidth },
                    ]}
                  >
                    <NoteTitle
                      key={selected.id}
                      note={selected}
                      colors={colors}
                      touch={!split}
                      maxHeight={titleMaxHeight}
                      onChange={(title) =>
                        props.onTitleChange(selected.id, title)
                      }
                    />
                    <View style={styles.richEditor} testID="note-editor">
                      {props.renderEditor({
                        noteId: selected.id,
                        dark,
                        autoFocus: freshNote,
                      })}
                    </View>
                  </View>
                </>
              )
            ) : (
              <View style={styles.welcome}>
                <Image
                  source={source}
                  style={styles.welcomeIcon}
                  accessibilityLabel=""
                />
                <Text
                  accessibilityRole="header"
                  style={[styles.welcomeTitle, { color: colors.text }]}
                >
                  {brand.copy.capture}
                  {"\n"}
                  {brand.copy.forget}
                </Text>
                <Text style={[styles.welcomeBody, { color: colors.muted }]}>
                  Место для мыслей.{"\n"}Выбери заметку или начни новую.
                </Text>
              </View>
            )}
          </View>
        )}
      </View>
      {props.error && (
        <View
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          style={[
            styles.errorBanner,
            { backgroundColor: colors.urgent, borderColor: colors.danger },
          ]}
        >
          <Text style={[styles.errorText, { color: colors.text }]}>
            {props.error}
          </Text>
          {props.onRetry && (
            <Pressable
              accessibilityRole="button"
              onPress={props.onRetry}
              style={styles.bannerAction}
            >
              <Text style={[styles.bannerActionText, { color: colors.danger }]}>
                Повторить
              </Text>
            </Pressable>
          )}
        </View>
      )}
      {props.canUndo && props.onUndo && (
        <View
          accessibilityLiveRegion="polite"
          style={[styles.undoBanner, { backgroundColor: colors.text }]}
        >
          <Text style={[styles.undoText, { color: colors.surface }]}>
            Заметка удалена
          </Text>
          <Pressable
            accessibilityRole="button"
            testID="undo-delete"
            onPress={props.onUndo}
            style={styles.bannerAction}
          >
            <Text style={[styles.bannerActionText, { color: colors.surface }]}>
              Отменить
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const webCursor: ViewStyle =
  Platform.OS === "web" ? ({ cursor: "pointer" } as ViewStyle) : {};

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  workspace: { flex: 1, flexDirection: "row", minHeight: 0 },
  sidebar: { minHeight: 0 },
  sidebarSplit: { width: appLayout.sidebarWidth, flexShrink: 0 },
  sidebarFull: { flex: 1 },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 24,
    height: 86,
  },
  brandIcon: { width: 33, height: 33, borderRadius: 8 },
  brandWordmark: { width: 118, height: 25 },
  listHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingHorizontal: 24,
    paddingTop: 18,
    paddingBottom: 18,
  },
  listTitle: { fontSize: 24, fontWeight: "700", letterSpacing: -0.8 },
  listCount: { fontSize: 14, paddingTop: 3, fontVariant: ["tabular-nums"] },
  createContainer: { paddingHorizontal: 20, paddingBottom: 20 },
  createButton: {
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    borderRadius: 9,
    paddingHorizontal: 18,
    ...webCursor,
  },
  createButtonCompact: { width: 44, minHeight: 44, paddingHorizontal: 0 },
  createButtonText: { fontSize: 14, fontWeight: "600" },
  hovered: { opacity: 0.85 },
  noteList: { paddingHorizontal: 12, paddingBottom: 16, gap: 5 },
  emptyList: { flexGrow: 1 },
  noteRow: {
    paddingHorizontal: 16,
    paddingTop: 15,
    paddingBottom: 13,
    borderRadius: 9,
    borderWidth: 1,
    ...webCursor,
  },
  noteRowHeading: { flexDirection: "row", alignItems: "center", gap: 8 },
  noteRowTitle: { flex: 1, fontWeight: "600", fontSize: 15, lineHeight: 21 },
  noteRowTitleTouch: { fontSize: 17, lineHeight: 24 },
  selectedDot: { width: 5, height: 5, borderRadius: 3 },
  notePreview: { fontSize: 13, lineHeight: 19, marginTop: 5, minHeight: 19 },
  notePreviewTouch: { fontSize: 15, lineHeight: 22 },
  noteDate: { fontSize: 11, marginTop: 9 },
  listEmpty: {
    alignItems: "center",
    paddingHorizontal: 15,
    paddingTop: 30,
    gap: 10,
  },
  listEmptyTitle: { fontSize: 15, fontWeight: "600", textAlign: "center" },
  emptyBody: { fontSize: 13, lineHeight: 21, textAlign: "center" },
  sidebarFooter: {
    minHeight: 69,
    borderTopWidth: StyleSheet.hairlineWidth,
    marginHorizontal: 24,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  motto: { fontSize: 11, letterSpacing: -0.1 },
  themeButton: {
    minHeight: appLayout.minTouchTarget,
    justifyContent: "center",
    ...webCursor,
  },
  themeText: { fontSize: 11 },
  editorPane: { flex: 1, minWidth: 0, minHeight: 0 },
  editorTopbar: {
    height: 68,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 28,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  editorTopbarLeft: {
    flexDirection: "row",
    alignItems: "center",
    minWidth: 0,
    gap: 22,
    flex: 1,
  },
  editorSectionLabel: { fontSize: 13 },
  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minWidth: 0,
    flexShrink: 1,
  },
  statusText: { fontSize: 11, flexShrink: 1 },
  statusDot: { height: 5, width: 5, borderRadius: 3 },
  backButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minHeight: appLayout.minTouchTarget,
    paddingRight: 10,
    ...webCursor,
  },
  backText: { fontSize: 14 },
  deleteButton: {
    minHeight: appLayout.minTouchTarget,
    minWidth: 65,
    paddingHorizontal: 10,
    justifyContent: "center",
    borderRadius: 7,
    ...webCursor,
  },
  deleteText: { fontSize: 12, textAlign: "center" },
  mobileStatus: { paddingHorizontal: 24, paddingTop: 15 },
  document: {
    flex: 1,
    width: "100%",
    alignSelf: "center",
    paddingTop: 43,
    paddingHorizontal: 40,
    minHeight: 0,
  },
  documentMobile: { paddingTop: 27, paddingHorizontal: 24 },
  documentTitle: {
    fontSize: 34,
    fontWeight: "700",
    letterSpacing: -1.1,
    lineHeight: 43,
    paddingHorizontal: 0,
    paddingTop: 0,
    paddingBottom: 20,
    minHeight: 64,
    maxHeight: 180,
    textAlignVertical: "top",
  },
  documentTitleMobile: { fontSize: 28, lineHeight: 36, letterSpacing: -0.8 },
  richEditor: { flex: 1, minHeight: 0, paddingBottom: 12 },
  welcome: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
    paddingBottom: 52,
  },
  welcomeIcon: { height: 64, width: 64, borderRadius: 15, marginBottom: 27 },
  welcomeTitle: {
    fontSize: 47,
    lineHeight: 50,
    letterSpacing: -2.3,
    fontWeight: "800",
    textAlign: "center",
  },
  welcomeBody: {
    fontSize: 14,
    lineHeight: 23,
    textAlign: "center",
    marginTop: 21,
  },
  errorBanner: {
    position: "absolute",
    bottom: 20,
    left: 20,
    right: 20,
    borderWidth: 1,
    borderRadius: 9,
    paddingLeft: 16,
    paddingRight: 8,
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  errorText: { fontSize: 13, lineHeight: 19, flex: 1 },
  bannerAction: {
    minHeight: appLayout.minTouchTarget,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
    ...webCursor,
  },
  bannerActionText: { fontSize: 13, fontWeight: "600" },
  undoBanner: {
    position: "absolute",
    bottom: 20,
    alignSelf: "center",
    minHeight: 52,
    borderRadius: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 18,
    paddingLeft: 18,
    paddingRight: 8,
  },
  undoText: { fontSize: 13 },
});

export type {
  DoompileAppProps,
  EditorRenderProps,
  NoteSummary,
  SaveStatus,
} from "./types";
