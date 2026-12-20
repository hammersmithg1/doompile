import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { Animated, Easing, type View } from "react-native";
import { useListAction, webA11y } from "./Ui";
import { SwipeScope } from "./SwipeActions";

type Exit = { child: ReactElement; index: number };
export const RemovedRows = createContext<readonly string[] | undefined>(undefined);

/** Keep a removed row only while its old space closes. Data and its receipt
 * must have left the source list first. An immediate Undo reuses the same key. */
export function CollapsingRows({ children }: { children: ReactElement[] }) {
  const reduce = useContext(SwipeScope)?.reduce;
  const removed = useContext(RemovedRows);
  const before = useRef(children);
  const [leaving, setLeaving] = useState<Exit | null>(null);
  const finish = useListAction((child: ReactElement) => {
    setLeaving(current => current?.child === child ? null : current);
  });
  let exit = reduce ? null : leaving;
  if (exit && children.some(child => child.key === exit?.child.key)) exit = null;
  // A full page immediately fills the gap from the next page. Match the
  // actual removal, not a row count change or a new search result.
  if (!reduce && removed && !exit) {
    const index = before.current.findIndex(child =>
      child.key && removed.includes(child.key) && !children.some(next => next.key === child.key));
    if (index >= 0) exit = { index, child: before.current[index] };
  }
  useLayoutEffect(() => {
    before.current = children;
    if (exit !== leaving) setLeaving(exit);
  });
  const result = children.slice();
  if (exit) result.splice(exit.index, 0, exit.child);
  return result.map(child => (
    <Row key={child.key} exiting={child === exit?.child} finish={finish}>{child}</Row>
  ));
}

function Row({ children, exiting, finish }: {
  children: ReactElement;
  exiting: boolean;
  finish: (child: ReactElement) => void;
}) {
  const row = useRef<View>(null);
  const [height, setHeight] = useState(0);
  const fraction = useRef(new Animated.Value(1)).current;
  useLayoutEffect(() => {
    if (!exiting) {
      if (height) setHeight(0);
      return;
    }
    if (!height) {
      // Measure just the departing row, while its old content still takes up
      // space. A fast swipe can precede the first asynchronous onLayout.
      let current = true;
      const view = row.current;
      if (!view) finish(children);
      else view.measure((_x, _y, _width, full) => {
        if (!current) return;
        if (full > 0) setHeight(full);
        else finish(children);
      });
      return () => { current = false; };
    }
    // A long list update can block the first paint for longer than the
    // animation. Begin on that frame, one frame into the same cubic curve.
    const duration = 180, step = 1000 / 60;
    const animation = Animated.timing(fraction, {
      toValue: 0, easing: Easing.out(Easing.cubic), duration: duration - step, useNativeDriver: false,
    });
    const frame = requestAnimationFrame(() => {
      fraction.setValue((1 - step / duration) ** 3);
      animation.start(({ finished }) => { if (finished) finish(children); });
    });
    return () => {
      cancelAnimationFrame(frame);
      animation.stop();
      fraction.setValue(1);
    };
  }, [exiting, children, finish, fraction, height]);
  return (
    <Animated.View
      ref={row}
      collapsable={false}
      pointerEvents={exiting ? "none" : "auto"}
      accessibilityElementsHidden={exiting}
      importantForAccessibility={exiting ? "no-hide-descendants" : "auto"}
      {...webA11y({ hidden: exiting })}
      style={exiting && height > 0 ? {
        overflow: "hidden", opacity: fraction,
        height: fraction.interpolate({ inputRange: [0, 1], outputRange: [0, height] }),
      } : undefined}
    >
      {children}
    </Animated.View>
  );
}
