import { useDriveNavigation, useWorkspaceView } from "./agent-screen";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  Action,
  Choice,
  controls,
  DialogActions,
  Field,
  Sheet,
} from "./Controls";
import { BackLayer } from "./BackLayer";
import { CloudClient, drivePath, errorLabel } from "./cloud-client";
import { useDragSurface } from "./DragSurface";
import { FileRow, type FileAction } from "./FileRow";
import {
  chooseFiles,
  collectDrop,
  downloadFile,
  importFiles,
  sendBatch,
} from "./file-transfer";
import { normalize } from "./library";
import { previousDirectory, type FileLocation } from "./navigation";
import { PublicLinkSheet } from "./PublicLink";
import type { DriveChange, DriveItem } from "./sharing";
import { SwipeScrollView } from "./SwipeActions";
import type { AppColors } from "./theme";
import { haptic, Icon, IconButton, useDesktop, useListAction } from "./Ui";

type Dialog =
  | { action: "folder" }
  | { action: "rename" | "share"; item: DriveItem }
  | { action: "move" | "trash"; items: DriveItem[] }
  | { action: "options" };
type Sort = "name" | "date" | "size";
const sorts = {
  name: "По названию",
  date: "Сначала новые",
  size: "Сначала большие",
};
const collator = new Intl.Collator("ru", {
  numeric: true,
  sensitivity: "base",
});
const byName = (a: DriveItem, b: DriveItem) => collator.compare(a.name, b.name);

export function FilesPanel({
  client,
  colors,
  active,
}: {
  client?: CloudClient;
  colors: AppColors;
  active: boolean;
}) {
  if (!client)
    return (
      <View style={s.empty}>
        <Icon name="cloud" color={colors.muted} size={34} />
        <Text style={{ color: colors.muted }}>
          Войди в аккаунт, чтобы открыть файлы.
        </Text>
      </View>
    );
  return <Drive client={client} colors={colors} active={active} />;
}

function Drive({
  client,
  colors,
  active,
}: {
  client: CloudClient;
  colors: AppColors;
  active: boolean;
}) {
  const drive = useDrive(client, active);
  const { route, previous } = drive;
  const pages = Platform.OS === "ios" && previous ? [previous, route] : [route];
  // Each visible directory owns its scroll and drag measurements. The two
  // layers share a single file listing, transfer lock and refresh subscription.
  return pages.map((page) => (
    <Directory
      key={Platform.OS === "ios" ? `${page.search}:${page.trash ? "trash" : page.folder}` : "drive"}
      drive={drive}
      location={page}
      active={active && page === route}
      covered={page !== route}
      colors={colors}
    />
  ));
}

function useDrive(client: CloudClient, active: boolean) {
  const [route, setRoute] = useState<FileLocation>({ folder: null, trash: false, search: false });
  const [data, setData] = useState<DriveItem[]>();
  const [sort, setSort] = useState<Sort>("name");
  const [selection, setSelection] = useState<string[]>([]);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const generation = useRef(0);
  const locked = useRef(false);
  const refresh = useListAction(async () => {
    const request = ++generation.current;
    try {
      const latest = await client.list();
      if (request !== generation.current) return;
      setData(latest);
      setRoute((route) =>
        route.folder && !latest.some((item) => item.id === route.folder && !item.trashedAt)
          ? { ...route, folder: null }
          : route,
      );
      setSelection((ids) =>
        ids.filter((id) => latest.some((item) => item.id === id)),
      );
    } catch (e) {
      if (request === generation.current) setError(errorLabel(e));
    }
  });
  useEffect(() => {
    if (!active) return;
    const update = () => {
      if (!locked.current) void refresh();
    };
    update();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") update();
    });
    if (Platform.OS === "web") window.addEventListener("focus", update);
    return () => {
      generation.current++;
      sub.remove();
      if (Platform.OS === "web") window.removeEventListener("focus", update);
    };
  }, [active, client, refresh]);

  useDriveNavigation(active, (command) => {
    if (command.folder !== undefined) navigate({ folder: command.folder, trash: false, search: false });
    if (!locked.current) void refresh();
  });
  const previous = useMemo(() => previousDirectory(route, data ?? []), [route, data]);
  function navigate(next: FileLocation) {
    setSelection([]);
    if (next.search === route.search || next.folder !== route.folder) setError("");
    setRoute(next);
  }
  return {
    client, route, previous, navigate, data, refresh, locked, sort, setSort, selection,
    setSelection, progress, setProgress, error, setError,
  };
}

function Directory({
  drive, location: route, active, covered, colors,
}: {
  drive: ReturnType<typeof useDrive>;
  location: FileLocation;
  active: boolean;
  covered: boolean;
  colors: AppColors;
}) {
  const {
    client, data, previous, refresh, locked, sort, setSort, setSelection, setProgress, setError,
  } = drive;
  const { folder, trash, search } = route;
  const selection = covered ? [] : drive.selection;
  const progress = covered ? "" : drive.progress;
  const error = covered ? "" : drive.error;
  const desktop = useDesktop();
  const [width, setWidth] = useState(0);
  const wide = width >= 680;
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<Dialog>();
  const [draft, setDraft] = useState("");
  const [destination, setDestination] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string>();
  const frame = useRef<View>(null);
  const busy = !!progress;
  const items = data ?? [];
  const path = useMemo(() => drivePath(items, folder), [data, folder]);
  const filter = normalize(query);
  const visible = useMemo(
    () =>
      items
        .filter(
          (item) =>
            !!item.trashedAt === trash &&
            (filter
              ? normalize(item.name).includes(filter)
              : trash || item.parentId === folder),
        )
        .sort(
          (a, b) =>
            Number(a.kind === "file") - Number(b.kind === "file") ||
            (sort === "date"
              ? (b.trashedAt ?? b.updatedAt).localeCompare(
                  a.trashedAt ?? a.updatedAt,
                )
              : sort === "size"
                ? (b.size ?? 0) - (a.size ?? 0)
                : 0) ||
            byName(a, b),
        ),
    [data, trash, filter, folder, sort],
  );
  useWorkspaceView(
    "files",
    () => ({
      folder: folder ?? undefined,
      query: query.slice(0, 160),
      filter: trash ? "trash" : sort,
      selected: selection.slice(0, 120),
      rows: data ? visible.slice(0, 120).map((f) => f.id) : undefined,
    }),
    active && !covered,
  );
  const chosen = visible.filter((item) => selection.includes(item.id));
  const close = () => {
    if (!locked.current) {
      setDialog(undefined);
      setError("");
    }
  };
  function present(dialog: Dialog) {
    setError("");
    setDestination(folder);
    setDraft(dialog.action === "rename" ? dialog.item.name : "");
    setDialog(dialog);
  }
  async function perform(message: string, work: () => Promise<string | void>) {
    if (locked.current) return;
    locked.current = true;
    setProgress(message);
    setError("");
    try {
      const warning = await work();
      setSelection([]);
      setDialog(undefined);
      if (warning) setError(warning);
      else haptic();
    } catch (e) {
      setError(errorLabel(e));
    } finally {
      await refresh();
      locked.current = false;
      setProgress("");
    }
  }
  const change = (input: DriveChange) =>
    perform("Сохраняем…", async () => {
      await client.change(input);
    });
  function upload() {
    if (Platform.OS === "web") {
      chooseFiles(
        (batch) =>
          void perform("Загружаем файлы…", () =>
            sendBatch(client, folder, batch, setProgress),
          ),
      );
    } else void perform("Добавляем файлы…", () => importFiles(client, folder));
  }

  const allowDrop = active && !trash && !busy && !dialog;
  const drop = useListAction((data: DataTransfer, key: string) => {
    const parent = key === "current" ? folder : key;
    const batch = collectDrop(data);
    void perform("Загружаем файлы…", async () =>
      sendBatch(client, parent, await batch, setProgress),
    );
  });
  useEffect(() => {
    if (Platform.OS !== "web" || !active) return;
    const node = frame.current as unknown as HTMLElement;
    const handle = (event: DragEvent) => {
      const data = event.dataTransfer;
      if (!data || !Array.from(data.types).includes("Files")) return;
      event.preventDefault();
      const key =
        (event.target as Element)
          .closest?.("[data-folder]")
          ?.getAttribute("data-folder") || "current";
      if (event.type === "drop") {
        setDragging(undefined);
        if (allowDrop) drop(data, key);
      } else {
        data.dropEffect = allowDrop ? "copy" : "none";
        if (allowDrop) setDragging(key);
      }
    };
    const leave = (event: DragEvent) => {
      if (!node.contains(event.relatedTarget as Node | null))
        setDragging(undefined);
    };
    node.addEventListener("dragover", handle);
    node.addEventListener("dragleave", leave);
    node.addEventListener("drop", handle);
    return () => {
      node.removeEventListener("dragover", handle);
      node.removeEventListener("dragleave", leave);
      node.removeEventListener("drop", handle);
    };
  }, [active, allowDrop, drop]);

  const surface = useDragSurface<string | null>({
    colors,
    hit(source, point, boxes) {
      for (const [key, box] of boxes) {
        if (
          point.y < box.y ||
          point.y > box.y + box.height ||
          point.x < box.x ||
          point.x > box.x + box.width
        )
          continue;
        const id = key === "up" ? (path[path.length - 2]?.id ?? null) : key;
        // All rows are lift anchors. Only folders and the parent accept a drop.
        const destination = id ? items.find((item) => item.id === id) : null;
        if (id && destination?.kind !== "folder") return;
        const selected = selection.includes(source) ? selection : [source];
        if (
          id &&
          drivePath(items, id).some((item) => selected.includes(item.id))
        )
          return;
        const name = destination?.name ?? "Мои файлы";
        return { key, caption: "В «" + name + "»", value: id };
      }
    },
    commit(source, parentId) {
      void change({
        action: "move",
        ids: selection.includes(source) ? selection : [source],
        parentId,
      });
    },
  });
  function navigate(next: FileLocation) {
    setQuery("");
    drive.navigate(next);
    if (Platform.OS !== "ios" && !next.search && !search) {
      surface.scroll.current?.scrollTo({ y: 0, animated: false });
    }
  }
  function go(id: string | null, inTrash = false) {
    navigate({ folder: id, trash: inTrash, search: false });
  }
  const back = () => { if (previous) navigate(previous); };
  function act(action: FileAction, item: DriveItem) {
    if (busy) return;
    switch (action) {
      case "open":
        return go(item.id);
      case "download":
        return void perform("Скачиваем…", () => downloadFile(client, item));
      case "select":
        if (!selection.includes(item.id) && selection.length >= 500) {
          setError("Можно выбрать до 500 объектов.");
          return;
        }
        setSelection((old) =>
          old.includes(item.id)
            ? old.filter((id) => id !== item.id)
            : [...old, item.id],
        );
        return;
      case "rename":
      case "share":
        return present({ action, item });
      case "move":
      case "trash":
        return present({
          action,
          items: selection.includes(item.id) ? chosen : [item],
        });
      case "restore":
        return void change({ action, ids: [item.id] });
    }
  }
  function saveName() {
    const name = draft.trim();
    if (!name) return;
    if (dialog?.action === "folder")
      void change({ action: "folder", name, parentId: folder });
    if (dialog?.action === "rename")
      void change({ action: "rename", name, id: dialog.item.id });
  }
  const warning = error ? (
    <Text
      accessibilityRole="alert"
      style={{ color: colors.danger, lineHeight: 20, flexShrink: 1 }}
    >
      {error}
    </Text>
  ) : null;
  const location = (id: string | null) =>
    drivePath(items, id)
      .map((item) => item.name)
      .join(" / ") || "Мои файлы";
  const movePath = drivePath(items, destination);
  const targets =
    dialog?.action === "move"
      ? items
          .filter(
            (item) =>
              item.kind === "folder" &&
              !item.trashedAt &&
              item.parentId === destination &&
              !dialog.items.some((entry) => entry.id === item.id),
          )
          .sort(byName)
      : [];
  const moveBlocked =
    dialog?.action === "move" &&
    (dialog.items.every((item) => item.parentId === destination) ||
      movePath.some((item) =>
        dialog.items.some((entry) => entry.id === item.id),
      ));
  const title = trash
    ? "Корзина"
    : (path[path.length - 1]?.name ?? "Мои файлы");
  const current = trash ? "Корзина" : filter ? "Результаты поиска" : title;
  const add = () => present({ action: "folder" });
  const panel = (
    <View
      ref={frame}
      testID="files-panel"
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={[
        controls.page,
        {
          maxWidth: 1060,
          paddingHorizontal: desktop ? 28 : 14,
          paddingTop: desktop ? 20 : 8,
          gap: desktop ? 12 : 6,
        },
      ]}
    >
      <View style={[controls.row, { gap: 4 }]}>
        {!search && (trash || folder) && (
          <IconButton
            colors={colors}
            compact={desktop}
            name="arrow-left"
            label="Назад"
            testID="files-up"
            onPress={back}
          />
        )}
        {search ? (
          <Field
            colors={colors}
            testID="files-query"
            accessibilityLabel="Поиск файлов"
            autoFocus
            autoCorrect={false}
            placeholder={trash ? "Найти в корзине" : "Найти во всех папках"}
            value={query}
            style={{ flex: 1, minWidth: 0 }}
            onChangeText={(value) => {
              setQuery(value);
              setSelection([]);
            }}
          />
        ) : (
          <Text
            testID="files-title"
            accessibilityRole="header"
            numberOfLines={1}
            style={[
              controls.pageTitle,
              { flex: 1, color: colors.text, fontSize: desktop ? 26 : 21 },
            ]}
          >
            {title}
          </Text>
        )}
        <IconButton
          colors={colors}
          name={search ? "x" : "search"}
          label={search ? "Закрыть поиск" : "Найти файл"}
          compact={desktop}
          testID="files-search"
          onPress={search ? back : () => navigate({ ...route, search: true })}
        />
        {!search && !trash && wide && (
          <>
            <Action
              colors={colors}
              label="Новая папка"
              icon="folder"
              disabled={busy}
              testID="files-new-folder"
              onPress={add}
            />
            <Action
              colors={colors}
              label="Загрузить"
              primary
              icon="cloud-upload"
              disabled={busy}
              testID="files-upload"
              onPress={upload}
            />
          </>
        )}
        <IconButton
          colors={colors}
          name="more-horizontal"
          compact={desktop}
          label="Параметры файлов"
          testID="files-options"
          onPress={() => present({ action: "options" })}
          disabled={busy}
        />
      </View>
      {!search && !trash && !wide && !chosen.length && (
        <View
          style={[controls.row, { gap: 2, justifyContent: "space-between" }]}
        >
          <View style={{ flex: 1 }}>
            <Action
              colors={colors}
              label="Новая папка"
              icon="folder"
              disabled={busy}
              testID="files-new-folder"
              onPress={add}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Action
              colors={colors}
              label="Загрузить"
              primary
              icon="cloud-upload"
              disabled={busy}
              testID="files-upload"
              onPress={upload}
            />
          </View>
        </View>
      )}
      {chosen.length > 0 ? (
        <View
          style={[
            controls.row,
            {
              backgroundColor: colors.limeSoft,
              borderRadius: 12,
              paddingHorizontal: 6,
              gap: 4,
            },
          ]}
        >
          <IconButton
            name="x"
            colors={colors}
            label="Снять выделение"
            testID="files-clear"
            onPress={() => setSelection([])}
          />
          <Text style={{ color: colors.text, flex: 1, fontWeight: "600" }}>
            Выбрано {chosen.length}
          </Text>
          {trash ? (
            <IconButton
              name="undo2"
              colors={colors}
              label="Восстановить"
              testID="files-restore"
              onPress={() =>
                void change({ action: "restore", ids: chosen.map((i) => i.id) })
              }
            />
          ) : (
            <>
              <IconButton
                name="folder"
                colors={colors}
                label="Переместить"
                testID="files-move"
                onPress={() => present({ action: "move", items: chosen })}
              />
              <IconButton
                name="trash2"
                colors={colors}
                label="В корзину"
                testID="files-trash"
                onPress={() => present({ action: "trash", items: chosen })}
              />
            </>
          )}
        </View>
      ) : (
        wide &&
        !!visible.length && (
          <View style={[controls.row, { paddingHorizontal: 6, gap: 12 }]}>
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                setSelection(visible.slice(0, 500).map((i) => i.id))
              }
              testID="files-all"
              accessibilityLabel="Выбрать всё"
              style={{
                width: 30,
                minHeight: 32,
                justifyContent: "center",
                alignItems: "center",
              }}
            >
              <Icon size={16} color={colors.muted} name="square" />
            </Pressable>
            {(["name", "date", "size"] as const).map((key) => (
              <Pressable
                key={key}
                accessibilityRole="button"
                accessibilityLabel={sorts[key]}
                onPress={() => setSort(key)}
                style={[
                  controls.row,
                  { gap: 4, minHeight: 32 },
                  key === "name"
                    ? { flex: 1 }
                    : {
                        width: key === "date" ? 119 : 91,
                        justifyContent: "flex-end",
                      },
                ]}
              >
                <Text style={{ color: colors.muted, fontSize: 13 }}>
                  {key === "name"
                    ? "Название"
                    : key === "date"
                      ? trash
                        ? "Удалено"
                        : "Изменено"
                      : "Размер"}
                </Text>
                {sort === key && (
                  <Icon
                    name={key === "name" ? "arrow-up" : "arrow-down"}
                    color={colors.muted}
                    size={14}
                  />
                )}
              </Pressable>
            ))}
            <View style={{ width: 23 }} />
          </View>
        )
      )}
      {busy && !dialog && (
        <View style={controls.row}>
          <ActivityIndicator color={colors.accent} />
          <Text numberOfLines={1} style={{ color: colors.muted, flex: 1 }}>
            {progress}
          </Text>
        </View>
      )}
      {!dialog && !!error && (
        <View style={controls.row}>
          {warning}
          <IconButton
            colors={colors}
            name="refresh-cw"
            label="Обновить"
            onPress={() => {
              setError("");
              void refresh();
            }}
          />
        </View>
      )}
      <View
        style={{ flex: 1, minHeight: 0 }}
        ref={surface.view}
        collapsable={false}
      >
        <SwipeScrollView
          ref={surface.scroll}
          {...surface.scrollProps}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ flexGrow: 1, paddingBottom: 24 }}
        >
          {!!path.length && !filter && (
            <View
              ref={surface.anchor("up")}
              collapsable={false}
              style={{
                maxHeight: 44,
                borderRadius: 9,
                backgroundColor:
                  surface.active?.target?.key === "up"
                    ? colors.limeSoft
                    : undefined,
              }}
            >
              {surface.active ? (
                <View
                  style={[
                    controls.row,
                    { height: desktop ? 34 : 44, paddingLeft: 12 },
                  ]}
                >
                  <Icon name="arrow-up" color={colors.text} size={17} />
                  <Text style={{ color: colors.text }}>На уровень выше</Text>
                </View>
              ) : (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={[controls.row, { gap: 6 }]}
                >
                  {[null, ...path].map((item) => (
                    <Pressable
                      key={item?.id ?? "root"}
                      accessibilityRole="button"
                      testID={"files-path-" + (item?.id ?? "root")}
                      onPress={() => go(item?.id ?? null)}
                      style={[
                        controls.row,
                        { minHeight: desktop ? 34 : 44, gap: 5, maxWidth: 220 },
                      ]}
                    >
                      {item && (
                        <Icon
                          name="chevron-right"
                          color={colors.muted}
                          size={14}
                        />
                      )}
                      <Text
                        numberOfLines={1}
                        style={{
                          color:
                            item?.id === folder ? colors.text : colors.muted,
                          fontSize: 14,
                          flexShrink: 1,
                        }}
                      >
                        {item?.name ?? "Мои файлы"}
                      </Text>
                    </Pressable>
                  ))}
                </ScrollView>
              )}
            </View>
          )}
          {!data && !error ? (
            <ActivityIndicator color={colors.accent} />
          ) : data && !visible.length ? (
            <View style={s.empty} testID="files-empty">
              <View style={[s.stamp, { backgroundColor: colors.tool }]}>
                <Icon
                  name={filter ? "search" : trash ? "trash2" : "cloud-upload"}
                  color={colors.muted}
                  size={32}
                />
              </View>
              <Text
                style={{
                  color: colors.text,
                  fontSize: 18,
                  fontWeight: "600",
                  textAlign: "center",
                }}
              >
                {filter
                  ? "Ничего не нашлось"
                  : trash
                    ? "Корзина пуста"
                    : folder
                      ? "Папка пуста"
                      : "Здесь будут твои файлы"}
              </Text>
              <Text
                style={[
                  controls.subtitle,
                  { color: colors.muted, textAlign: "center", maxWidth: 340 },
                ]}
              >
                {filter
                  ? "Попробуй другое название."
                  : trash
                    ? "Здесь можно восстановить удалённые файлы и папки."
                    : Platform.OS === "web" && desktop
                      ? "Перетащи сюда файлы или папки с компьютера. Размер одного файла до 512 МБ."
                      : "Нажми «Загрузить» и выбери файлы до 512 МБ каждый."}
              </Text>
            </View>
          ) : (
            visible.map((item) => (
              <View
                key={item.id}
                collapsable={false}
                ref={surface.anchor(item.id)}
                {...(Platform.OS === "web" && item.kind === "folder" && !trash
                  ? { dataSet: { folder: item.id } }
                  : {})}
                style={{
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderColor: colors.line,
                  opacity:
                    surface.active?.moving && surface.active.source === item.id
                      ? 0.6
                      : 1,
                }}
              >
                <FileRow
                  colors={colors}
                  item={item}
                  act={act}
                  wide={wide}
                  disabled={busy}
                  location={filter ? location(item.parentId) : undefined}
                  selected={selection.includes(item.id)}
                  selecting={!!chosen.length}
                  highlight={
                    surface.active?.target?.key === item.id ||
                    dragging === item.id
                  }
                  drag={!trash ? surface.drag(item.id, item.name) : undefined}
                />
              </View>
            ))
          )}
        </SwipeScrollView>
        {surface.overlay}
      </View>
      {dragging === "current" && (
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            s.empty,
            {
              borderColor: colors.accent,
              borderRadius: 14,
              borderWidth: 2,
              borderStyle: "dashed",
            },
          ]}
        >
          <Text
            style={{
              backgroundColor: colors.limeSoft,
              color: colors.text,
              padding: 16,
              borderRadius: 10,
              fontWeight: "600",
            }}
          >
            Загрузить в «{title}»
          </Text>
        </View>
      )}
      {dialog?.action === "options" && (
        <Sheet title={current} colors={colors} close={close}>
          <View style={{ gap: 3 }}>
            {(Object.keys(sorts) as Sort[]).map((key) => (
              <Choice
                key={key}
                colors={colors}
                label={sorts[key]}
                selected={sort === key}
                onPress={() => {
                  setSort(key);
                  close();
                }}
              />
            ))}
          </View>
          <Action
            label="Обновить"
            icon="refresh-cw"
            colors={colors}
            onPress={() => {
              close();
              void refresh();
            }}
          />
          <Action
            label={trash ? "Мои файлы" : "Корзина"}
            icon={trash ? "folder" : "trash2"}
            colors={colors}
            testID="files-toggle-trash"
            onPress={() => {
              close();
              go(null, !trash);
            }}
          />
        </Sheet>
      )}
      {dialog?.action === "share" && (
        <PublicLinkSheet
          client={client}
          colors={colors}
          close={close}
          target={{ kind: "file", id: dialog.item.id, name: dialog.item.name }}
          onChange={() => void refresh()}
        />
      )}
      {(dialog?.action === "folder" || dialog?.action === "rename") && (
        <Sheet
          colors={colors}
          close={close}
          title={dialog.action === "folder" ? "Новая папка" : "Переименовать"}
        >
          <Field
            draft
            colors={colors}
            autoFocus
            selectTextOnFocus
            value={draft}
            testID="file-name"
            editable={!busy}
            placeholder="Название"
            accessibilityLabel="Название"
            autoCorrect={false}
            maxLength={255}
            onChangeText={setDraft}
            onSubmitEditing={saveName}
          />
          {warning}
          <DialogActions colors={colors} cancel={close}>
            <Action
              primary
              label={dialog.action === "folder" ? "Создать" : "Сохранить"}
              colors={colors}
              testID="file-name-save"
              disabled={busy || !draft.trim()}
              onPress={saveName}
            />
          </DialogActions>
        </Sheet>
      )}
      {dialog?.action === "move" && (
        <Sheet
          colors={colors}
          close={close}
          title="Переместить"
          footer={
            <DialogActions colors={colors} cancel={close}>
              <Action
                primary
                label="Переместить сюда"
                colors={colors}
                testID="files-move-confirm"
                disabled={busy || moveBlocked}
                onPress={() =>
                  void change({
                    action: "move",
                    ids: dialog.items.map((item) => item.id),
                    parentId: destination,
                  })
                }
              />
            </DialogActions>
          }
        >
          <View style={controls.row}>
            {destination && (
              <IconButton
                name="arrow-left"
                colors={colors}
                testID="destination-up"
                label="На уровень выше"
                onPress={() =>
                  setDestination(movePath[movePath.length - 2]?.id ?? null)
                }
              />
            )}
            <Text style={{ color: colors.text, fontWeight: "600", flex: 1 }}>
              Мои файлы{movePath.map((item) => " / " + item.name).join("")}
            </Text>
          </View>
          {targets.map((item) => (
            <Action
              key={item.id}
              label={item.name}
              icon="folder"
              colors={colors}
              testID={"destination-" + item.id}
              onPress={() => setDestination(item.id)}
            />
          ))}
          {!targets.length && (
            <Text style={{ color: colors.muted }}>Вложенных папок нет</Text>
          )}
          {warning}
        </Sheet>
      )}
      {dialog?.action === "trash" && (
        <Sheet colors={colors} close={close} title="В корзину?">
          <Text style={{ color: colors.text, fontSize: 16, fontWeight: "500" }}>
            {dialog.items.length === 1
              ? dialog.items[0].name
              : "Выбрано объектов — " + dialog.items.length}
          </Text>
          <Text style={{ color: colors.muted, lineHeight: 21 }}>
            Содержимое папок тоже попадёт в корзину. Файлы можно восстановить, а
            доступ по ссылкам закроется.
          </Text>
          {warning}
          <DialogActions colors={colors} cancel={close}>
            <Action
              danger
              label="В корзину"
              testID="files-trash-confirm"
              colors={colors}
              disabled={busy}
              onPress={() =>
                void change({
                  action: "trash",
                  ids: dialog.items.map((item) => item.id),
                })
              }
            />
          </DialogActions>
        </Sheet>
      )}
    </View>
  );
  return (
    <BackLayer background={colors.background} covered={covered} onBack={back}
      disabled={!active || !previous || busy || !!dialog || !!surface.active}>
      {panel}
    </BackLayer>
  );
}

const s = StyleSheet.create({
  empty: {
    flex: 1,
    minHeight: 160,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    gap: 10,
  },
  stamp: {
    width: 66,
    height: 66,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
    marginBottom: 6,
  },
});
