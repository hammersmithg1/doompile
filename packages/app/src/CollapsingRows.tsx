import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { Animated, Easing } from "react-native";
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
  const height = useRef(0);
  const fraction = useRef(new Animated.Value(1)).current;
  useLayoutEffect(() => {
    if (!exiting) return;
    if (!height.current) {
      finish(children);
      return;
    }
    const animation = Animated.timing(fraction, {
      toValue: 0, easing: Easing.out(Easing.cubic), duration: 180, useNativeDriver: false,
    });
    animation.start(({ finished }) => { if (finished) finish(children); });
    return () => {
      animation.stop();
      fraction.setValue(1);
    };
  }, [exiting, children, finish, fraction]);
  return (
    <Animated.View
      pointerEvents={exiting ? "none" : "auto"}
      accessibilityElementsHidden={exiting}
      importantForAccessibility={exiting ? "no-hide-descendants" : "auto"}
      {...webA11y({ hidden: exiting })}
      onLayout={({ nativeEvent }) => { if (!exiting) height.current = nativeEvent.layout.height; }}
      style={exiting ? {
        overflow: "hidden", opacity: fraction,
        height: fraction.interpolate({ inputRange: [0, 1], outputRange: [0, height.current] }),
      } : undefined}
    >
      {children}
    </Animated.View>
  );
}
