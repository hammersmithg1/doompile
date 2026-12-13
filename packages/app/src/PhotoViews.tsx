import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Image, NativeModules, Platform, Pressable, Text, View } from "react-native";
import { chooseBrowserPhoto, photoIds, photoMime, type Photos } from "./photos";
import type { EditorProps } from "./Workspace";
import type { AppColors } from "./theme";
import { Icon } from "./Ui";

export async function choosePhoto() {
  const value =
    Platform.OS === "web"
      ? await chooseBrowserPhoto()
      : ((await NativeModules.DPPhotos.pick()) as string | null);
  if (value) photoMime(value);
  return value;
}

export async function pastedMacPhoto(uri: string) {
  const value = (await NativeModules.DPPhotos.pastedImage(uri)) as string;
  photoMime(value);
  return value;
}

function useImages(store: Photos, ids: string[], active: boolean) {
  const [values, set] = useState<Record<string, string | null>>({});
  const { generation } = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const keys = ids.join(",");
  useEffect(() => {
    let alive = true;
    if (!active || !keys) return;
    const load = async () => {
      for (const id of keys.split(",")) {
        const value = await store.get(id).catch(() => null);
        if (!alive) return;
        set((old) => (old[id] === value ? old : { ...old, [id]: value }));
      }
    };
    void load();
    return () => {
      alive = false;
    };
  }, [store, keys, active, generation]);
  return values;
}

export function PhotoEditor({
  store,
  editor,
  render,
}: {
  store: Photos;
  editor: EditorProps;
  render: (props: EditorProps) => ReactNode;
}) {
  const ids = useMemo(() => photoIds(editor.note.content), [editor.note.content]);
  const values = useImages(store, ids, editor.active !== false);
  return render(
    ids.length
      ? {
          ...editor,
          mediaState: {
            ...editor.mediaState,
            photos: Object.fromEntries(ids.filter((id) => id in values).map((id) => [id, values[id]])),
          },
        }
      : editor,
  );
}

export function PhotoPreview({
  store,
  id,
  colors,
  active,
  full = false,
  thumbnail = false,
}: {
  store: Photos;
  id: string;
  colors: AppColors;
  active: boolean;
  full?: boolean;
  thumbnail?: boolean;
}) {
  const data = useImages(store, [id], active)[id];
  const [aspect, setAspect] = useState(1);
  const size = full ? 350 : thumbnail ? 66 : 128;
  if (!data)
    return (
      <View
        style={{
          backgroundColor: colors.tool,
          borderRadius: 12,
          padding: 8,
          minHeight: thumbnail ? 66 : 104,
          minWidth: thumbnail ? 60 : 110,
          alignItems: "center",
          gap: 6,
          paddingBottom: full || thumbnail ? 8 : 32,
        }}
      >
        <Icon name="image" color={colors.muted} />
        {data === null && (
          <Pressable accessibilityRole="button" onPress={() => void store.sync(true)}>
            <Text style={{ color: colors.accent, fontSize: 14 }}>Загрузить ещё раз</Text>
          </Pressable>
        )}
      </View>
    );
  // A native inbox photo fills its button edge to edge. Expose one target,
  // with the caption and actions on the button, including for VoiceOver.
  const decorative = !full && Platform.OS !== "web";
  const image = (
    <Image
      accessible={!decorative}
      accessibilityLabel={decorative ? undefined : "Фотография"}
      testID={decorative ? undefined : "photo-" + id}
      source={{ uri: data }}
      style={{
        width: full ? "100%" : thumbnail ? 66 : Math.min(244, Math.max(108, Math.round(size * aspect))),
        maxWidth: "100%",
        height: size,
        borderRadius: 12,
        backgroundColor: colors.tool,
      }}
      onLoad={
        full || thumbnail
          ? undefined
          : ({ nativeEvent: { source } }) => {
              if (source?.height && source.width) setAspect(source.width / source.height);
            }
      }
      resizeMode="contain"
    />
  );
  if (!decorative) return image;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      collapsable={false}
    >
      {image}
    </View>
  );
}
