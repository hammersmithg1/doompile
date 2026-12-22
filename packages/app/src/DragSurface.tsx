import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Animated, Platform, Text, View, type ScrollView, type ScrollViewProps } from "react-native";
import { haptic, Icon, useListAction } from "./Ui";
import type { DragPoint, RowDrag } from "./horizontal";
import type { AppColors } from "./theme";

// The macOS Fabric touch handler reports pageY from the top of NSWindow,
// including the title bar. View.measure() reports content coordinates.
// Read the difference from the host, including after a fullscreen change.
export const DragWindowInset = createContext(0);

export type DropBox = DragPoint & { width: number; height: number };
export type DropHit<T> = { key: string; caption: string; value: T };
type Session<T> = {
  source: string;
  title: string;
  frame?: DropBox;
  boxes: Map<string, DropBox>;
  origin: number;
  point?: DragPoint;
  target?: DropHit<T>;
  animation?: number;
};

function measure(node: View, callback: (box: DropBox) => void) {
  if (Platform.OS === "web") {
    const rect = (node as unknown as HTMLElement).getBoundingClientRect();
    callback({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
  } else {
    node.measure((_left, _top, width, height, x, y) => callback({ x, y, width, height }));
  }
}

/** Measure mounted destinations once on lift. Only crossing a destination
 * re-renders the list. The label follows the finger without moving any rows. */
export function useDragSurface<T>({
  horizontal = false, colors, hit, commit,
}: {
  horizontal?: boolean;
  colors: AppColors;
  hit: (source: string, point: DragPoint, boxes: ReadonlyMap<string, DropBox>) => DropHit<T> | undefined;
  commit: (source: string, target: T) => void;
}) {
  const top = useContext(DragWindowInset);
  const view = useRef<View>(null);
  const scroll = useRef<ScrollView>(null);
  const position = useRef(0);
  const length = useRef(0);
  const boxes = useRef(new Map<string, View>());
  const current = useRef<Session<T> | null>(null);
  const [active, setActive] = useState<{ source: string; title: string; moving: boolean; target?: DropHit<T> }>();
  const [preview] = useState(() => new Animated.ValueXY());
  const anchor = (key: string) => (node: View | null) => {
    if (node) boxes.current.set(key, node);
    else boxes.current.delete(key);
  };
  const cancel = useListAction(() => {
    const drag = current.current;
    if (drag?.animation !== undefined) cancelAnimationFrame(drag.animation);
    current.current = null;
  });
  useEffect(() => cancel, [cancel]);
  const update = useListAction((drag: Session<T>) => {
    if (drag !== current.current || !drag.point || !drag.frame) return;
    const { frame, point, origin } = drag;
    const x = point.x - frame.x, y = point.y - frame.y;
    const delta = position.current - origin;
    const inside = x >= -8 && x <= frame.width + 8 && y >= -8 && y <= frame.height + 8;
    const target = inside ? hit(drag.source, {
      x: point.x + (horizontal ? delta : 0),
      y: point.y + (horizontal ? 0 : delta),
    }, drag.boxes) : undefined;
    if (!active?.moving || target?.key !== drag.target?.key) {
      if (target && target.key !== drag.target?.key) haptic();
      setActive({ source: drag.source, title: drag.title, moving: true, target });
      drag.target = target;
    }
    const labelWidth = Math.min(196, frame.width - 12);
    preview.setValue({
      x: Math.max(6, Math.min(x - labelWidth / 2, frame.width - labelWidth - 6)),
      // The label may overlap the header. Flipping it from below the
      // pointer to above it mid-gesture produced a 96 pt jump on the first row.
      y: Math.max(6 - frame.y, y - 68),
    });

    // Keep scrolling while held at the edge, including when the finger is still.
    const coordinate = horizontal ? x : y;
    const size = horizontal ? frame.width : frame.height;
    const zone = Math.min(56, size / 5);
    const step = coordinate < zone ? -Math.ceil((zone - coordinate) / 4) :
      coordinate > size - zone ? Math.ceil((coordinate - size + zone) / 4) : 0;
    const next = Math.max(0, Math.min(position.current + step, length.current - size));
    if (inside && step && Math.abs(next - position.current) >= 1 && drag.animation === undefined) {
      drag.animation = requestAnimationFrame(() => {
        drag.animation = undefined;
        if (drag !== current.current) return;
        position.current = next;
        scroll.current?.scrollTo(horizontal ? { x: next, animated: false } : { y: next, animated: false });
        update(drag);
      });
    }
  });
  const drag = (source: string, title: string): RowDrag => ({
    mouse: horizontal ? "both" : "vertical",
    start() {
      cancel();
      const session: Session<T> = { source, title, boxes: new Map(), origin: position.current };
      current.current = session;
      setActive({ source, title, moving: false });
      if (view.current) measure(view.current, frame => { session.frame = frame; update(session); });
      for (const [key, node] of boxes.current) measure(node, box => {
        if (box.width && box.height) session.boxes.set(key, box);
        if (session.point) update(session);
      });
    },
    move(point) {
      const session = current.current;
      if (!session) return;
      session.point = top ? { x: point.x, y: point.y - top } : point;
      update(session);
    },
    finish(save) {
      const session = current.current;
      cancel();
      setActive(undefined);
      if (save && session?.target) {
        haptic();
        commit(session.source, session.target.value);
      }
    },
  });
  const scrollProps: ScrollViewProps = {
    scrollEventThrottle: 16,
    onContentSizeChange: (w, h) => { length.current = horizontal ? w : h; },
    onScroll: ({ nativeEvent }) => {
      position.current = nativeEvent.contentOffset[horizontal ? "x" : "y"];
    },
  };
  const overlay = active?.moving && (
    <Animated.View testID="drag-preview" pointerEvents="none" style={{
      position: "absolute", top: 0, left: 0, transform: preview.getTranslateTransform(),
      width: 196, maxWidth: "96%", borderRadius: 13, backgroundColor: colors.text,
      paddingHorizontal: 12, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 8,
    }}>
      <Icon name={active.target ? "arrow-up-right" : "grip-vertical"} size={16} color={colors.background} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: colors.background, fontWeight: "600", fontSize: 14 }}>{active.title}</Text>
        <Text numberOfLines={1} style={{ color: colors.background, fontSize: 12, opacity: .8 }}>
          {active.target?.caption ?? "Выбери место"}
        </Text>
      </View>
    </Animated.View>
  );
  return { view, scroll, scrollProps, anchor, drag, active, overlay };
}
