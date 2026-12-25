import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Platform, Text, View, type ScrollView, type ScrollViewProps } from "react-native";
import { haptic, Icon, useDesktop, useListAction, webA11y } from "./Ui";
import type { DragPoint, RowDrag } from "./horizontal";
import type { AppColors } from "./theme";

// pageX/Y and measure() share the Fabric root (including the Mac title
// area). Never use monitor dimensions as a proxy for the window origin.
export type DropBox = DragPoint & { width: number; height: number };
export type DropHit<T> = { key: string; caption: string; value: T };
type Session<T> = {
  source: string;
  title: string;
  frame?: DropBox;
  anchor: string;
  start: DragPoint;
  moving?: boolean;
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

/** Measure destinations once on lift. The target and the preview use the
 * same point even when the list scrolls under a stationary pointer. */
export function useDragSurface<T>({
  horizontal = false, colors, hit, commit, renderPreview,
}: {
  horizontal?: boolean;
  renderPreview?: (source: string) => ReactNode;
  colors: AppColors;
  hit: (source: string, point: DragPoint, boxes: ReadonlyMap<string, DropBox>) => DropHit<T> | undefined;
  commit: (source: string, target: T) => void;
}) {
  const desktop = useDesktop();
  const view = useRef<View>(null);
  const scroll = useRef<ScrollView>(null);
  const position = useRef(0);
  const length = useRef(0);
  const boxes = useRef(new Map<string, View>());
  const current = useRef<Session<T> | null>(null);
  const [active, setActive] = useState<{ source: string; title: string; moving: boolean; box?: DropBox; target?: DropHit<T> }>();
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
    const source = drag.boxes.get(drag.anchor);
    if (drag !== current.current || !drag.point || !drag.frame || !source) return;
    const { frame, point, origin, start } = drag;
    const x = point.x - frame.x, y = point.y - frame.y;
    const delta = position.current - origin;
    const inside = x >= -8 && x <= frame.width + 8 && y >= -8 && y <= frame.height + 8;
    const target = inside ? hit(drag.source, {
      x: point.x + (horizontal ? delta : 0),
      y: point.y + (horizontal ? 0 : delta),
    }, drag.boxes) : undefined;
    if (!drag.moving || target?.key !== drag.target?.key) {
      drag.moving = true;
      if (target && target.key !== drag.target?.key) haptic();
      setActive({ source: drag.source, title: drag.title, moving: true, target, box: source });
      drag.target = target;
    }
    // On a pointer device lift the actual card at the grabbed point. A
    // finger needs a little vertical space to see the drop target.
    const dx = Math.max(0, Math.min(source.width, start.x - source.x));
    const dy = Math.max(0, Math.min(source.height, start.y - source.y));
    preview.setValue({
      x: desktop ? x - dx : Math.max(6, Math.min(x - dx, frame.width - source.width - 6)),
      y: desktop ? y - dy : Math.max(6 - frame.y, y - source.height - 28),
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
  const drag = (source: string, title: string, anchor = source): RowDrag => ({
    mouse: horizontal ? "both" : "vertical",
    start(start) {
      cancel();
      const session: Session<T> = { source, title, anchor, start, boxes: new Map(), origin: position.current };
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
      session.point = point;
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
  const overlay = active?.moving && active.box && (
    <Animated.View testID="drag-preview" pointerEvents="none" accessibilityElementsHidden
      {...webA11y({ hidden: true })} style={{
        position: "absolute", top: 0, left: 0, zIndex: 10, transform: preview.getTranslateTransform(),
        width: active.box.width, height: active.box.height, borderRadius: horizontal ? 11 : 8,
        shadowColor: "#000", shadowOpacity: .18, shadowOffset: { width: 0, height: 6 }, shadowRadius: 12,
        backgroundColor: colors.surface, borderColor: colors.line, borderWidth: 1,
        ...(Platform.OS === "web" && { boxShadow: "0 6px 21px rgba(0,0,0,0.16)" }),
      }}>
      {renderPreview?.(active.source) ?? (
        <View style={{ paddingHorizontal: desktop ? 12 : 14, flexDirection: "row", alignItems: "center", gap: 9, flex: 1 }}>
          <Icon name="file" size={17} color={colors.muted} />
          <Text numberOfLines={1} style={{ color: colors.text, flex: 1, fontWeight: "500", fontSize: desktop ? 14 : 16 }}>{active.title}</Text>
        </View>
      )}
      {!!active.target && (
        <View style={{
          position: "absolute", alignSelf: "center", maxWidth: "96%", borderRadius: 8,
          top: horizontal ? -15 : desktop ? active.box.height + 5 : -30,
          flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 5, paddingHorizontal: 9,
          backgroundColor: horizontal ? colors.lime : colors.text,
          ...(horizontal && { right: 8, paddingVertical: 3 }),
        }}>
          {!horizontal && <Icon name="arrow-up-right" size={14} color={colors.background} />}
          <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, fontWeight: "500",
            color: horizontal ? colors.onLime : colors.background }}>{active.target.caption}</Text>
        </View>
      )}
    </Animated.View>
  );
  return { view, scroll, scrollProps, anchor, drag, active, overlay };
}
