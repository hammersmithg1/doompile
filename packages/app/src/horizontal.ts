import {
  createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef,
  type ComponentProps, type MutableRefObject,
} from "react";
import { PanResponder, Platform, type View } from "react-native";
import { useListAction } from "./Ui";

type Axis = "row" | "list" | undefined;

// Decide once, before a horizontal drag competes with the vertical list.
// The finger may leave the row or drift vertically after that decision.
export function horizontalIntent(dx: number, dy: number): Axis {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 9) return;
  return Math.abs(dx) > Math.abs(dy) * 1.25 ? "row" : "list";
}

export const HorizontalScrollLock = createContext<(() => () => void) | null>(null);
export const ActiveHorizontalDrag = createContext<MutableRefObject<(() => void) | null> | null>(null);

// WebKit can synthesize a click after pointerup, even on a nested Pressable.
// RN Web doesn't forward onClickCapture. Stop only that gesture's click at the
// DOM boundary, including when a quick action has unmounted the original row.
function suppressDragClick(doc: Document) {
  function stop(event: MouseEvent) {
    if (!event.detail) return;
    event.preventDefault();
    event.stopPropagation();
    clear();
  }
  function clear() {
    clearTimeout(timer);
    doc.removeEventListener("click", stop, true);
    doc.removeEventListener("pointerdown", clear, true);
    doc.removeEventListener("keydown", clear, true);
  }
  const timer = setTimeout(clear, 450);
  doc.addEventListener("click", stop, true);
  doc.addEventListener("pointerdown", clear, true);
  doc.addEventListener("keydown", clear, true);
}

// Mouse selection can start below the gesture threshold and extend into
// neighbouring rows despite pointer capture. Guard only the accepted drag.
function guardDragSelection(doc: Document, previous?: Range) {
  const prevent = (event: Event) => event.preventDefault();
  const discard = () => {
    const selection = doc.getSelection();
    if (selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0) !== previous)
      selection.removeAllRanges();
  };
  doc.addEventListener("selectstart", prevent, true);
  doc.addEventListener("mousemove", prevent, true);
  doc.addEventListener("selectionchange", discard);
  discard();
  return () => {
    doc.removeEventListener("selectstart", prevent, true);
    doc.removeEventListener("mousemove", prevent, true);
    doc.removeEventListener("selectionchange", discard);
    discard();
  };
}

export function useHorizontalDrag({
  canStart, move, finish, begin, moved, enabled = true,
}: {
  canStart: (dx: number) => boolean;
  move: (dx: number) => void;
  finish: (commit: boolean, velocity: number) => void;
  begin?: (localX: number) => void;
  moved?: (active: boolean) => void;
  enabled?: boolean;
}): ComponentProps<typeof View> {
  const axis = useRef<Axis>(undefined);
  const release = useRef<(() => void) | null>(null);
  const lock = useContext(HorizontalScrollLock);
  const active = useContext(ActiveHorizontalDrag);
  const allowed = useRef(canStart);
  allowed.current = canStart;
  const start = useListAction((x: number) => {
    axis.current = undefined;
    begin?.(x);
  });
  const preventTap = useListAction((moving: boolean) => moved?.(moving));
  const choose = useCallback((dx: number, dy: number) => {
    if (!axis.current) {
      const intent = horizontalIntent(dx, dy);
      axis.current = intent === "row" && !allowed.current(dx) ? "list" : intent;
    }
    if (axis.current) preventTap(true);
    return axis.current === "row";
  }, [preventTap]);
  const end = useListAction((commit: boolean, velocity: number = 0) => {
    if (active?.current === cancelDrag) active.current = null;
    release.current?.();
    release.current = null;
    const intent = axis.current;
    axis.current = undefined;
    if (intent) preventTap(false);
    if (intent === "row") finish(commit, Number.isFinite(velocity) ? velocity : 0);
  });
  const cancelDrag = useListAction(() => end(false));
  const drag = useListAction((dx: number) => {
    if (active && active.current !== cancelDrag) {
      active.current?.();
      active.current = cancelDrag;
    }
    move(dx);
  });
  useLayoutEffect(() => {
    if (!enabled) end(false);
    return () => {
      if (active?.current === cancelDrag) active.current = null;
      release.current?.();
      release.current = null;
    };
  }, [active, cancelDrag, enabled, end]);
  return useMemo(() => {
    if (!enabled) return {};
    if (Platform.OS === "web") {
      return {
        onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
          if (!event.isPrimary || event.button) return;
          const target = event.target as HTMLElement;
          if (target?.isContentEditable || target?.closest?.('input,textarea,select,[role="textbox"],[role="searchbox"]')) return;
          // An active nested control (e.g. the audio scrubber) owns this drag.
          event.stopPropagation();
          const root = event.currentTarget;
          const doc = root.ownerDocument;
          const { pointerId, pointerType, clientX: x, clientY: y } = event;
          const selection = pointerType === "mouse" ? doc.getSelection() : null;
          const previous = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : undefined;
          let releaseSelection: (() => void) | undefined;
          let last = x, at = event.timeStamp, velocity = 0;
          start(x - root.getBoundingClientRect().left);
          function update(e: PointerEvent) {
            if (e.pointerId !== pointerId) return;
            const dx = e.clientX - x;
            if (!choose(dx, e.clientY - y)) return;
            if (!root.hasPointerCapture?.(pointerId) && e.buttons) {
              try { root.setPointerCapture?.(pointerId); } catch { return cancel(); }
            }
            if (pointerType === "mouse") releaseSelection ??= guardDragSelection(doc, previous);
            const elapsed = e.timeStamp - at;
            if (elapsed > 0) {
              velocity = (e.clientX - last) / elapsed;
              last = e.clientX;
              at = e.timeStamp;
            }
            drag(dx);
          }
          function touch(e: TouchEvent) {
            if (e.touches.length !== 1) return cancel();
            const point = e.touches[0];
            if (choose(point.clientX - x, point.clientY - y) && e.cancelable) e.preventDefault();
          }
          function up(e: PointerEvent) {
            if (e.pointerId !== pointerId) return;
            end(true, e.timeStamp - at < 90 ? velocity : 0);
          }
          function cancel() {
            end(false);
          }
          function lost(e: PointerEvent) {
            if (e.target === root && e.pointerId === pointerId) cancel();
          }
          doc.addEventListener("pointermove", update, true);
          doc.addEventListener("pointerup", up, true);
          doc.addEventListener("pointercancel", cancel, true);
          doc.addEventListener("pointerdown", cancel, true);
          root.addEventListener("lostpointercapture", lost);
          root.addEventListener("touchmove", touch, { passive: false, capture: true });
          window.addEventListener("blur", cancel);
          release.current = () => {
            releaseSelection?.();
            if (axis.current) suppressDragClick(doc);
            doc.removeEventListener("pointermove", update, true);
            doc.removeEventListener("pointerup", up, true);
            doc.removeEventListener("pointercancel", cancel, true);
            doc.removeEventListener("pointerdown", cancel, true);
            root.removeEventListener("lostpointercapture", lost);
            root.removeEventListener("touchmove", touch, true);
            window.removeEventListener("blur", cancel);
          };
        },
      } as unknown as ComponentProps<typeof View>;
    }
    if (Platform.OS !== "ios" && Platform.OS !== "macos") return {};
    // PanResponder zeroes dx on grant, even when the row claimed an
    // in-progress movement. Keep the distance that resolved the direction.
    let claimed = 0;
    const pan = PanResponder.create({
      onStartShouldSetPanResponderCapture: (e, g) => {
        if (g.numberActiveTouches === 1) start(e.nativeEvent.locationX);
        else end(false);
        return false;
      },
      onMoveShouldSetPanResponderCapture: (_, g) => {
        if (g.numberActiveTouches !== 1 || !choose(g.dx, g.dy)) return false;
        claimed = g.dx;
        return true;
      },
      onPanResponderGrant: () => {
        release.current = lock?.() ?? null;
        drag(claimed);
      },
      // A second finger can land and lift without a move after the first
      // already won the responder. Cancel before that release can commit.
      onPanResponderStart: (_, g) => {
        if (g.numberActiveTouches > 1) end(false);
      },
      onPanResponderTerminationRequest: () => axis.current !== "row",
      onPanResponderMove: (_, g) => {
        if (g.numberActiveTouches > 1) end(false);
        else if (axis.current === "row") drag(claimed + g.dx);
      },
      onPanResponderRelease: (_, g) => end(true, g.vx),
      onPanResponderTerminate: () => end(false),
    });
    const releaseList = () => { if (axis.current === "list") end(false); };
    return { ...pan.panHandlers, onTouchEnd: releaseList, onTouchCancel: releaseList };
  }, [choose, drag, enabled, end, lock, start]);
}
