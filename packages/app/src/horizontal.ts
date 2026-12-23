import {
  createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef,
  type ComponentProps, type MutableRefObject,
} from "react";
import { PanResponder, Platform, type View } from "react-native";
import { haptic, useListAction } from "./Ui";

type Axis = "row" | "list" | "held" | "drag" | undefined;
export type DragPoint = { x: number; y: number };
export type RowHold = (phase: "preview" | "release" | "cancel", point: DragPoint) => void;
export type RowDrag = {
  /** Tree rows still support horizontal swiping with a mouse. */
  mouse: "vertical" | "both";
  start: (point: DragPoint) => void;
  move: (point: DragPoint) => void;
  finish: (commit: boolean) => void;
};

const holdDelay = 380;
const dragThreshold = 13;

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
  canStart, move, finish, begin, moved, lift, onHold, onSecondary, enabled = true,
}: {
  canStart: (dx: number) => boolean;
  move: (dx: number) => void;
  finish: (commit: boolean, velocity: number) => void;
  begin?: (localX: number) => void;
  moved?: (active: boolean) => void;
  lift?: RowDrag;
  onHold?: RowHold;
  onSecondary?: (point: DragPoint) => void;
  enabled?: boolean;
}): ComponentProps<typeof View> {
  const secondary = useListAction((point: DragPoint) => onSecondary?.(point));
  const axis = useRef<Axis>(undefined);
  const release = useRef<(() => void) | null>(null);
  const lock = useContext(HorizontalScrollLock);
  const active = useContext(ActiveHorizontalDrag);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unlock = useRef<(() => void) | null>(null);
  const mouse = useRef(false);
  const origin = useRef<DragPoint>({ x: 0, y: 0 });
  const drift = useRef<DragPoint>({ x: 0, y: 0 });
  const allowed = useRef(canStart);
  allowed.current = canStart;
  const stopTimer = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const preventTap = useListAction((moving: boolean) => moved?.(moving));

  const end = useListAction((commit: boolean, velocity: number = 0) => {
    if (active?.current === cancelDrag) active.current = null;
    stopTimer();
    unlock.current?.();
    unlock.current = null;
    release.current?.();
    release.current = null;
    const intent = axis.current;
    axis.current = undefined;
    if (intent) preventTap(false);
    if (intent === "row") finish(commit, Number.isFinite(velocity) ? velocity : 0);
    if (intent === "held") onHold?.(commit ? "release" : "cancel", origin.current);
    if (intent === "held" || intent === "drag") lift?.finish(commit && intent === "drag");
  });
  const cancelDrag = useListAction(() => end(false));
  const claim = useListAction(() => {
    if (active && active.current !== cancelDrag) {
      active.current?.();
      active.current = cancelDrag;
    }
    unlock.current ??= lock?.() ?? null;
  });
  const hold = useListAction((immediateDrag = false) => {
    stopTimer();
    if (!enabled || (!lift && !onHold) || axis.current) return;
    axis.current = immediateDrag ? "drag" : "held";
    claim();
    preventTap(true);
    haptic();
    lift?.start(origin.current);
    if (!immediateDrag) onHold?.("preview", origin.current);
  });
  const start = useListAction((localX: number, x: number, y: number, pointerMouse: boolean) => {
    stopTimer();
    axis.current = undefined;
    origin.current = { x, y };
    drift.current = { x: 0, y: 0 };
    mouse.current = pointerMouse;
    begin?.(localX);
    if ((lift || onHold) && Platform.OS !== 'macos') {
      if (active && active.current !== cancelDrag) {
        active.current?.();
        active.current = cancelDrag;
      }
      timer.current = setTimeout(() => hold(), holdDelay);
    }
  });
  const choose = useListAction((dx: number, dy: number) => {
    if (!axis.current) {
      // AppKit sends mouse events, including trackpad clicks. Begin the
      // drag on deliberate movement and leave scrolling to the scroll view.
      const intent = Platform.OS === "macos" && lift && Math.hypot(dx, dy) >= 5
        ? "list" : horizontalIntent(dx, dy);
      if (!intent) {
        drift.current = { x: dx, y: dy };
        return false;
      }
      stopTimer();
      if (lift && mouse.current && (intent === "list" || lift.mouse === "both")) hold(true);
      else axis.current = intent === "row" && !allowed.current(dx) ? "list" : intent;
    }
    // Measure deliberate movement from the position at the haptic, so a
    // thumb settling on the glass doesn't immediately dismiss the menu.
    if (axis.current === "held" && lift &&
        Math.hypot(dx - drift.current.x, dy - drift.current.y) >= dragThreshold) {
      axis.current = "drag";
      onHold?.("cancel", origin.current);
    }
    if (axis.current) preventTap(true);
    return axis.current === "row" || axis.current === "drag";
  });
  const drag = useListAction((dx: number, point: DragPoint) => {
    claim();
    if (axis.current === "drag") lift?.move(point);
    else if (axis.current === "row") move(dx);
  });
  useLayoutEffect(() => {
    if (!enabled) end(false);
    return () => {
      if (active?.current === cancelDrag) active.current = null;
      stopTimer();
      unlock.current?.();
      unlock.current = null;
      release.current?.();
      release.current = null;
      if (axis.current === "held" || axis.current === "drag") cancelDrag();
    };
  }, [active, cancelDrag, enabled, end, stopTimer]);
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
          start(x - root.getBoundingClientRect().left, x, y, pointerType === "mouse");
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
            drag(dx, { x: e.clientX, y: e.clientY });
          }
          function touch(e: TouchEvent) {
            if (e.touches.length !== 1) return cancel();
            const point = e.touches[0];
            if ((choose(point.clientX - x, point.clientY - y) || axis.current === "held") && e.cancelable)
              e.preventDefault();
          }
          function up(e: PointerEvent) {
            if (e.pointerId !== pointerId) return;
            end(true, e.timeStamp - at < 90 ? velocity : 0);
          }
          function cancel() {
            end(false);
          }
          function escape(e: KeyboardEvent) {
            if (e.key === "Escape") cancel();
          }
          function lost(e: PointerEvent) {
            if (e.target === root && e.pointerId === pointerId) cancel();
          }
          doc.addEventListener("keydown", escape, true);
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
            doc.removeEventListener("keydown", escape, true);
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
    let claimed = 0, contextClick = false;
    const pan = PanResponder.create({
      onStartShouldSetPanResponderCapture: (e, g) => {
        contextClick = false;
        if (g.numberActiveTouches === 1) {
          const { locationX, pageX, pageY } = e.nativeEvent;
          if (Platform.OS === "macos" && onSecondary) {
            const click = e.nativeEvent as { button?: number; ctrlKey?: boolean };
            if (click.button === 2 || click.ctrlKey) {
              // Capture ⌃-click too, before a nested checkbox gets a press.
              contextClick = true;
              secondary({ x: pageX, y: pageY });
              return true;
            }
          }
          start(locationX, pageX, pageY, Platform.OS === "macos");
        }
        else end(false);
        return false;
      },
      onMoveShouldSetPanResponderCapture: (_, g) => {
        if (contextClick || g.numberActiveTouches !== 1 || !choose(g.dx, g.dy)) return false;
        claimed = g.dx;
        return true;
      },
      onPanResponderGrant: e => {
        if (!contextClick) drag(claimed, { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY });
      },
      // A second finger can land and lift without a move after the first
      // already won the responder. Cancel before that release can commit.
      onPanResponderStart: (_, g) => {
        if (g.numberActiveTouches > 1) end(false);
      },
      onPanResponderTerminationRequest: () => axis.current !== "row" && axis.current !== "drag" && axis.current !== "held",
      onPanResponderMove: (e, g) => {
        if (g.numberActiveTouches > 1) end(false);
        else if (!contextClick) drag(claimed + g.dx, { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY });
      },
      onPanResponderRelease: (_, g) => end(true, g.vx),
      onPanResponderTerminate: () => end(false),
    });
    // A stationary touch stays with its original Pressable. Keep suppressing
    // the release tap even if the menu has already been visible for seconds.
    return {
      ...pan.panHandlers,
      // Fabric checks for onAuxClick on mouse-down before allowing AppKit
      // to open a parent menu. The capture handler above has already opened
      // the row menu at the pointer, so consume the release only once.
      ...(Platform.OS === "macos" && onSecondary ? {
        onAuxClick: (event: { stopPropagation(): void }) => event.stopPropagation(),
      } : {}),
      onTouchEnd: () => {
        if (axis.current !== "drag" && axis.current !== "row") end(true);
      },
      onTouchCancel: () => end(false),
    };
  }, [choose, drag, enabled, end, lock, start, secondary, !!onSecondary]);
}
