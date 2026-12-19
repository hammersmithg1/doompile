import { useCallback, useMemo, useRef, type ComponentProps, type PointerEvent } from "react";
import { PanResponder, Platform, type View } from "react-native";
import { useListAction } from "./Ui";

type Axis = "row" | "list" | undefined;

// Decide once, before a horizontal drag competes with the vertical list.
// The finger may leave the row or drift vertically after that decision.
export function horizontalIntent(dx: number, dy: number): Axis {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 9) return;
  return Math.abs(dx) > Math.abs(dy) * 1.25 ? "row" : "list";
}

export function useHorizontalDrag({
  canStart, move, finish,
}: {
  canStart: (dx: number) => boolean;
  move: (dx: number) => void;
  finish: (commit: boolean, velocity: number) => void;
}): ComponentProps<typeof View> {
  const axis = useRef<Axis>(undefined);
  const pointer = useRef<{ id: number; x: number; y: number; last: number; at: number; velocity: number } | null>(null);
  const allowed = useRef(canStart);
  allowed.current = canStart;
  const choose = useCallback((dx: number, dy: number) => {
    if (!axis.current) {
      const intent = horizontalIntent(dx, dy);
      axis.current = intent === "row" && !allowed.current(dx) ? "list" : intent;
    }
    return axis.current === "row";
  }, []);
  const drag = useListAction(move);
  const end = useListAction((commit: boolean, velocity: number = 0) => {
    pointer.current = null;
    if (axis.current === "row") finish(commit, Number.isFinite(velocity) ? velocity : 0);
    axis.current = undefined;
  });
  return useMemo(() => {
    if (Platform.OS === "web") {
      return {
        onPointerDown: (event: PointerEvent) => {
          if (!event.isPrimary || event.button) return end(false);
          axis.current = undefined;
          pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY,
            last: event.clientX, at: event.timeStamp, velocity: 0 };
        },
        onPointerMove: (event: PointerEvent<HTMLElement>) => {
          const start = pointer.current;
          if (!start || event.pointerId !== start.id) return;
          const dx = event.clientX - start.x;
          if (!choose(dx, event.clientY - start.y)) return;
          if (!event.currentTarget.hasPointerCapture?.(start.id))
            event.currentTarget.setPointerCapture?.(start.id);
          const elapsed = event.timeStamp - start.at;
          if (elapsed > 0) {
            start.velocity = (event.clientX - start.last) / elapsed;
            start.last = event.clientX;
            start.at = event.timeStamp;
          }
          drag(dx);
        },
        onPointerCancel: () => end(false),
        onLostPointerCapture: (event: PointerEvent) => {
          if (event.currentTarget === event.target && pointer.current?.id === event.pointerId) end(false);
        },
        onPointerUp: (event: PointerEvent) => {
          const start = pointer.current;
          if (!start || event.pointerId !== start.id) return;
          end(true, event.timeStamp - start.at < 90 ? start.velocity : 0);
        },
        onPointerLeave: () => { if (!axis.current) pointer.current = null; },
      } as unknown as ComponentProps<typeof View>;
    }
    if (Platform.OS !== "ios") return {};
    // PanResponder zeroes dx on grant, even when the row claimed an
    // in-progress movement. Keep the distance that resolved the direction.
    let claimed = 0;
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: (_, g) => {
        if (g.numberActiveTouches === 1) axis.current = undefined;
        return false;
      },
      onMoveShouldSetPanResponderCapture: (_, g) => {
        if (g.numberActiveTouches !== 1 || !choose(g.dx, g.dy)) return false;
        claimed = g.dx;
        return true;
      },
      onPanResponderGrant: () => drag(claimed),
      onPanResponderTerminationRequest: () => axis.current !== "row",
      onPanResponderMove: (_, g) => {
        if (g.numberActiveTouches > 1) end(false);
        else if (axis.current === "row") drag(claimed + g.dx);
      },
      onPanResponderRelease: (_, g) => end(true, g.vx),
      onPanResponderTerminate: () => end(false),
    }).panHandlers;
  }, [choose, drag, end]);
}
