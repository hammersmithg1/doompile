import { createContext, createElement, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Image, NativeModules, Platform, Text, View } from "react-native";
import { chooseBrowserPhoto, photoIds, photoMime, type Photos } from "./photos";
import type { EditorProps } from "./Workspace";
import type { AppColors } from "./theme";
import { Pressable, Icon } from "./Ui";

export async function choosePhoto() {
  const value =
    Platform.OS === "web"
      ? await chooseBrowserPhoto()
      : ((await NativeModules.DPPhotos.pick()) as string | null);
  if (value) photoMime(value);
  return value;
}
export function cancelPhotoChoice() {
  if (Platform.OS === "ios" || Platform.OS === "macos") NativeModules.DPPhotos.cancelPick();
}

export async function pastedMacPhoto(uri: string) {
  const value = (await NativeModules.DPPhotos.pastedImage(uri)) as string;
  photoMime(value);
  return value;
}

type PhotoSize = { width: number; height: number };
type Preview = { id: string; data: string; size?: PhotoSize };

// A swipe can open a picture straight from the feed. A tap opens it
// via the actions sheet. Keep the bytes already on screen available
// to either transition, only within the same account's media store.
type VisiblePhoto = Preview & { views: number };
const visible = new WeakMap<Photos, Map<string, VisiblePhoto>>();
const InspectedPhoto = createContext<Preview | undefined>(undefined);

function useImages(store: Photos, ids: string[], active: boolean, initial?: Preview, confirmed?: boolean) {
  const [values, set] = useState<Record<string, string | null>>(() => initial ? { [initial.id]: initial.data } : {});
  const { generation } = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const keys = ids.join(",");
  useEffect(() => {
    let alive = true;
    if (!active || !keys) return;
    const load = async () => {
      for (const id of keys.split(",")) {
        // Photo IDs are immutable, including across a sync refresh.
        const value = initial?.id === id ? initial.data : await store.get(id).catch(() => null);
        if (!alive) return;
        set((old) => (old[id] === value ? old : { ...old, [id]: value }));
      }
    };
    void load();
    return () => {
      alive = false;
    };
  // An initially missing image can arrive on another device while this row
  // stays visible. Re-read it when the remote media receipt arrives.
  }, [store, keys, active, generation, initial, confirmed]);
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
  const [preview] = useState(() => {
    if (editor.embedded || editor.readOnly || editor.active === false) return;
    return visible.get(store)?.get(ids[0]);
  });
  const values = useImages(store, ids, editor.active !== false, preview);
  const output = render(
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
  return preview
    ? <InspectedPhoto.Provider value={preview}>{output}</InspectedPhoto.Provider>
    : output;
}

// The inbox and the opening editor both show the full image. Use the
// browser's intrinsic size directly. An off-DOM load event can lose its
// image target by the time React Native Web finishes decoding.
export function NaturalPhoto({ data, colors, id, maxHeight }: {
  data: string; colors: AppColors; id?: string; maxHeight?: number;
}) {
  const inbox = !!id;
  const recent = useContext(InspectedPhoto);
  const known = recent?.data === data ? recent.size : undefined;
  const [dimensions, setDimensions] = useState<PhotoSize>();
  const [area, setArea] = useState(0);
  useEffect(() => {
    if (Platform.OS === "web" || inbox || known) return;
    // onLoad reports the downsampled bitmap on Apple platforms. A thumbnail
    // has the right ratio but cannot tell us how large the original is.
    let live = true;
    void Image.getSize(data).then(({ width, height }) => {
      if (live && width > 0 && height > 0) setDimensions({ width, height });
    }).catch(() => { /* Keep the native aspect-fit frame. */ });
    return () => { live = false; };
  }, [inbox, data, known]);
  if (Platform.OS === "web") {
    return createElement("img", {
      src: data, alt: inbox ? "Фотография" : "", draggable: false,
      "data-testid": id ? "photo-" + id : undefined,
      style: {
        display: "block", alignSelf: "flex-start", borderRadius: 12, objectFit: "contain",
        ...(inbox ? {
          maxWidth: 244, maxHeight: 128, minWidth: 96, minHeight: 72, flexShrink: 1, backgroundColor: colors.tool,
        } : { maxWidth: "100%", maxHeight }),
      },
    });
  }
  const size = known ?? dimensions ?? { width: 128, height: 128 };
  const scale = inbox ? Math.min(244 / size.width, 128 / size.height) :
    Math.min(1, (area || size.width) / size.width, (maxHeight ?? 128) / size.height);
  const fitting = !inbox && !known && (!area || !dimensions);
  const width = fitting ? "100%" : Math.max(inbox ? 96 : 1, Math.round(size.width * scale));
  const height = fitting ? maxHeight : Math.max(inbox ? 72 : 1, Math.round(size.height * scale));
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      collapsable={false} onLayout={inbox ? undefined : (e) => setArea(e.nativeEvent.layout.width)}>
      <Image
        accessible={false}
        source={{ uri: data }}
        resizeMode="contain"
        style={{ width, height, maxWidth: "100%", borderRadius: 12, backgroundColor: fitting ? undefined : colors.tool }}
        onLoad={inbox ? ({ nativeEvent: { source } }) => {
          if (source?.width && source?.height) setDimensions({ width: source.width, height: source.height });
        } : undefined}
      />
    </View>
  );
}

export function PhotoPreview({
  store,
  id,
  colors,
  active,
  full = false,
  thumbnail = false,
  confirmed,
}: {
  store: Photos;
  id: string;
  colors: AppColors;
  active: boolean;
  full?: boolean;
  thumbnail?: boolean;
  confirmed?: boolean;
}) {
  const initial = active ? visible.get(store)?.get(id) : undefined;
  const data = useImages(store, [id], active, initial, confirmed)[id];
  useEffect(() => {
    if (!active || !data) return;
    let photos = visible.get(store);
    if (!photos) {
      photos = new Map();
      visible.set(store, photos);
    }
    const preview: VisiblePhoto = photos.get(id) ?? { id, data, views: 0 };
    preview.views++;
    photos.set(id, preview);
    // Only the Mac inspector needs the original size up front. Resizing
    // an NSImageView after its first paint cross-fades two copies.
    if (full && Platform.OS === "macos" && !preview.size) {
      void Image.getSize(data).then(({ width, height }) => {
        if (width > 0 && height > 0) preview.size = { width, height };
      }).catch(() => { /* The editor can measure the image again on demand. */ });
    }
    return () => { if (--preview.views === 0) photos.delete(id); };
  }, [active, full, data, id, store]);
  const size = full ? 350 : 66;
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
        {data === null && (full ? (
          <Pressable accessibilityRole="button" onPress={() => void store.sync(true)}>
            <Text style={{ color: colors.accent, fontSize: 14 }}>Загрузить ещё раз</Text>
          </Pressable>
        ) : (
          <Text style={{ color: colors.muted, fontSize: 12 }}>{thumbnail ? "Нет фото" : "Фото пока недоступно"}</Text>
        ))}
      </View>
    );
  if (!full && !thumbnail) return <NaturalPhoto data={data} colors={colors} id={id} />;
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
        width: full ? "100%" : size,
        maxWidth: "100%",
        height: size,
        borderRadius: 12,
        backgroundColor: colors.tool,
      }}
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
