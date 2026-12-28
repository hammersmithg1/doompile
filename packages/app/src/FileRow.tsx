import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Action, controls, Sheet } from "./Controls";
import { SwipeActions, useRowMenu } from "./SwipeActions";
import { Icon, IconButton, useDesktop } from "./Ui";
import type { RowDrag } from "./horizontal";
import type { AppColors } from "./theme";
import { type DriveItem, formatFileSize } from "./sharing";

export type FileAction =
  | "open"
  | "download"
  | "rename"
  | "share"
  | "move"
  | "select"
  | "trash"
  | "restore";

const stamp = new Intl.DateTimeFormat("ru", {
  day: "numeric",
  month: "short",
  year: "numeric",
});
function symbol(item: DriveItem) {
  if (item.kind === "folder") return "folder";
  const ext = item.name.split(".").pop()?.toLowerCase() ?? "";
  if (["png", "webp", "jpeg", "jpg", "heic", "gif", "avif"].includes(ext))
    return "image";
  if (["zip", "7z", "rar", "gz", "tar"].includes(ext)) return "file-archive";
  if (["xls", "csv", "xlsx", "numbers"].includes(ext)) return "table2";
  if (["ppt", "pptx", "key"].includes(ext)) return "presentation";
  if (["txt", "doc", "docx", "pdf", "md", "rtf"].includes(ext))
    return "file-text";
  if (["mp4", "mov", "mp3", "wav", "m4a", "ogg", "webm"].includes(ext))
    return "play";
  return "file";
}

export function FileRow({
  item,
  colors,
  wide,
  selected,
  selecting,
  highlight,
  location,
  drag,
  act,
  disabled,
}: {
  item: DriveItem;
  colors: AppColors;
  wide: boolean;
  selected: boolean;
  selecting: boolean;
  highlight: boolean;
  location?: string;
  drag?: RowDrag;
  act: (action: FileAction, item: DriveItem) => void;
  disabled: boolean;
}) {
  const desktop = useDesktop();
  const { menu, show, close, run, onHold } = useRowMenu(() => item);
  const folder = item.kind === "folder";
  const date = stamp.format(new Date(item.trashedAt ?? item.updatedAt));
  const size = item.size === null ? "" : formatFileSize(item.size);
  const select = () => act("select", item);
  const open = () =>
    selecting
      ? select()
      : folder && !item.trashedAt
        ? act("open", item)
        : show();
  function command(action: FileAction) {
    return () => run(() => act(action, menu!.actions));
  }
  const actionLabel = "Действия · " + item.name;
  return (
    <>
      <SwipeActions
        colors={colors}
        menu={show}
        onHold={onHold}
        open={open}
        drag={drag}
        disabled={disabled}
        revision={item.id + item.updatedAt}
        menuButton={false}
        menuLabel={actionLabel}
        left={
          item.trashedAt
            ? undefined
            : {
                label: "В корзину",
                hint: "В корзину",
                icon: "trash2",
                danger: true,
                run: () => act("trash", item),
              }
        }
        right={{
          label: "Выбрать",
          hint: "Выбрать",
          icon: "circle-check",
          run: select,
        }}
      >
        {(control, canTap) => (
          <View
            style={[
              controls.row,
              {
                gap: 2,
                paddingHorizontal: 4,
                borderRadius: 10,
                backgroundColor:
                  highlight || selected ? colors.limeSoft : "transparent",
              },
            ]}
          >
            {(desktop || selecting) && (
              <IconButton
                colors={colors}
                compact={desktop}
                name={selected ? "circle-check" : "square"}
                label={
                  (selected ? "Снять выделение · " : "Выбрать · ") + item.name
                }
                testID={"file-select-" + item.id}
                size={desktop ? 16 : 21}
                disabled={disabled}
                onPress={() => {
                  if (canTap()) select();
                }}
              />
            )}
            <Pressable
              {...control}
              accessibilityRole="button"
              disabled={disabled}
              accessibilityState={{ selected }}
              accessibilityLabel={[
                item.name,
                folder ? "Папка" : size,
                item.shared ? "Публичная ссылка" : "",
                date,
              ]
                .filter(Boolean)
                .join(". ")}
              testID={"file-" + item.id}
              style={({ pressed }) => [
                controls.row,
                {
                  flex: 1,
                  minWidth: 0,
                  gap: desktop ? 12 : 10,
                  minHeight: desktop ? 54 : 64,
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <View
                style={[
                  s.icon,
                  { backgroundColor: folder ? colors.limeSoft : colors.tool },
                ]}
              >
                <Icon
                  name={symbol(item)}
                  size={20}
                  color={folder ? colors.accent : colors.muted}
                />
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text
                  numberOfLines={1}
                  ellipsizeMode="middle"
                  style={{
                    color: colors.text,
                    fontSize: desktop ? 15 : 16,
                    lineHeight: 21,
                    fontWeight: "500",
                  }}
                >
                  {item.name}
                </Text>
                {(!wide || !!location) && (
                  <Text
                    numberOfLines={1}
                    style={{
                      color: colors.muted,
                      fontSize: 13,
                      lineHeight: 17,
                    }}
                  >
                    {[location, !wide && size, !wide && date]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                )}
              </View>
              {item.shared && (
                <Icon name="globe2" color={colors.accent} size={17} />
              )}
              {wide && (
                <>
                  <Text
                    style={{
                      color: colors.muted,
                      fontSize: 14,
                      width: 119,
                      textAlign: "right",
                    }}
                  >
                    {date}
                  </Text>
                  <Text
                    style={{
                      color: colors.muted,
                      fontSize: 14,
                      width: 91,
                      textAlign: "right",
                    }}
                  >
                    {size || "—"}
                  </Text>
                </>
              )}
            </Pressable>
            <IconButton
              name="more-horizontal"
              colors={colors}
              compact={desktop}
              label={actionLabel}
              disabled={disabled}
              testID={"file-menu-" + item.id}
              onPress={(e) => {
                if (canTap())
                  show({ x: e.nativeEvent.pageX, y: e.nativeEvent.pageY });
              }}
            />
          </View>
        )}
      </SwipeActions>
      {menu && (
        <Sheet
          colors={colors}
          title={menu.actions.name}
          menu={menu}
          close={close}
        >
          {item.trashedAt ? (
            <Action
              colors={colors}
              label="Восстановить"
              testID="file-restore"
              icon="undo2"
              onPress={command("restore")}
            />
          ) : (
            <>
              {folder ? (
                <Action
                  colors={colors}
                  label="Открыть папку"
                  icon="folder"
                  onPress={command("open")}
                />
              ) : (
                <>
                  <Action
                    colors={colors}
                    label={
                      Platform.OS === "web" ? "Скачать" : "Сохранить копию"
                    }
                    icon="download"
                    testID="file-download"
                    onPress={command("download")}
                  />
                  <Action
                    colors={colors}
                    label={item.shared ? "Публичная ссылка" : "Поделиться"}
                    icon="globe2"
                    testID="file-share"
                    onPress={command("share")}
                  />
                </>
              )}
              <Action
                colors={colors}
                label="Переименовать"
                icon="square-pen"
                testID="file-rename"
                onPress={command("rename")}
              />
              <Action
                colors={colors}
                label="Переместить"
                icon="folder"
                testID="file-move"
                onPress={command("move")}
              />
            </>
          )}
          <Action
            colors={colors}
            label={selected ? "Снять выделение" : "Выбрать"}
            icon="circle-check"
            testID="file-select"
            onPress={command("select")}
          />
          {!item.trashedAt && (
            <Action
              colors={colors}
              label="В корзину"
              danger
              icon="trash2"
              testID="file-trash"
              onPress={command("trash")}
            />
          )}
        </Sheet>
      )}
    </>
  );
}

const s = StyleSheet.create({
  icon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
});
