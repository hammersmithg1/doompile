import { createContext, createElement, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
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

type PhotoSize = { width: number; height: number };
type Preview = { id: string; data: string; size?: PhotoSize };

// Carry one inspected picture from the actions sheet to its own page.
// Stores belong to a single workspace. Never key a cache by a global photo ID.
const inspected = new WeakMap<Photos, Preview>();
const InspectedPhoto = createContext<Preview | undefined>(undefined);

function useImages(store: Photos, ids: string[], active: boolean, initial?: Preview) {
  const [values, set] = useState<Record<string, string | null>>(() => initial ? { [initial.id]: initial.data } : {});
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
  const [preview] = useState(() => {
    if (Platform.OS !== "macos" || editor.embedded || editor.readOnly || editor.active === false) return;
    const saved = inspected.get(store);
    return saved && saved.id === ids[0] ? saved : undefined;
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
}: {
  store: Photos;
  id: string;
  colors: AppColors;
  active: boolean;
  full?: boolean;
  thumbnail?: boolean;
}) {
  const data = useImages(store, [id], active)[id];
  useEffect(() => {
    if (Platform.OS !== "macos" || !active || !full || !data) return;
    // Measure the original while it is already visible. Resizing an NSImageView
    // after it paints cross-fades two differently sized copies of the picture.
    const preview: Preview = { id, data };
    inspected.set(store, preview);
    void Image.getSize(data).then(({ width, height }) => {
      if (width > 0 && height > 0) preview.size = { width, height };
    }).catch(() => { /* The editor can measure the image again on demand. */ });
    return () => { if (inspected.get(store) === preview) inspected.delete(store); };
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
        {data === null && (
          <Pressable accessibilityRole="button" onPress={() => void store.sync(true)}>
            <Text style={{ color: colors.accent, fontSize: 14 }}>Загрузить ещё раз</Text>
          </Pressable>
        )}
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
