import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Platform, StyleSheet, View } from "react-native";
import type { AppPage } from "./navigation";
import { webA11y } from "./Ui";
import { useReducedMotion } from "./useReducedMotion";

const order: AppPage[] = ["profile", "notes", "daily", "tasks"];
type Scene = { page: AppPage; position: Animated.Value };
type Transition = {
  token: number;
  page: AppPage;
  scenes: Scene[];
  incoming: Scene;
  direction: number;
  width: number;
  animate: boolean;
};

export interface MobilePageTransitionProps {
  page: AppPage;
  renderPage: (page: AppPage, active: boolean) => ReactNode;
  /** Search keeps the current scene alive while taking keyboard and touch focus. */
  interactive?: boolean;
}

export function MobilePageTransition({
  page,
  renderPage,
  interactive = true,
}: MobilePageTransitionProps) {
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const [scenes, setScenes] = useState<Scene[]>(() => [
    { page, position: new Animated.Value(0) },
  ]);
  const scenesRef = useRef(scenes);
  const previous = useRef(page);
  const latestPage = useRef(page);
  latestPage.current = page;
  const generation = useRef(0);
  const animations = useRef<Animated.CompositeAnimation[]>([]);
  const pending = useRef<Transition | null>(null);

  useEffect(() => {
    const interrupted = pending.current?.animate === true;
    const token = ++generation.current;
    animations.current.forEach((animation) => animation.stop());
    scenesRef.current.forEach((scene) => scene.position.stopAnimation());
    const oldPage = previous.current;
    const direction = order.indexOf(page) >= order.indexOf(oldPage) ? 1 : -1;
    let incoming = scenesRef.current.find((scene) => scene.page === page);
    if (!incoming)
      incoming = { page, position: new Animated.Value(direction * width) };
    const outgoing = scenesRef.current.find(
      (scene) => scene.page === oldPage && scene.page !== page,
    );
    const animate = !interrupted && !reduced && width > 0 && Boolean(outgoing);
    // Retargeting a partly visible incoming page can leave both retained
    // pages offscreen. A rapid sequence settles directly on its last choice.
    if (!animate) incoming.position.setValue(0);
    const next = animate && outgoing ? [outgoing, incoming] : [incoming];
    scenesRef.current = next;
    previous.current = page;
    pending.current = {
      token,
      page,
      scenes: next,
      incoming,
      direction,
      width,
      animate,
    };
    setScenes(next);
    return () => {
      ++generation.current;
    };
  }, [page, reduced, width]);

  useEffect(() => {
    const transition = pending.current;
    if (!transition || transition.scenes !== scenes) return;
    const current = () =>
      pending.current === transition &&
      generation.current === transition.token &&
      latestPage.current === transition.page;
    const complete = () => {
      if (!current()) return;
      pending.current = null;
      transition.incoming.position.setValue(0);
      scenesRef.current = [transition.incoming];
      setScenes([transition.incoming]);
    };
    if (!transition.animate) {
      complete();
      return;
    }
    let started: Animated.CompositeAnimation[] = [];
    // The incoming Animated.View must attach before playback. Its development
    // StrictMode mount cleanup detaches values and cancels an earlier start.
    const frame = requestAnimationFrame(() => {
      if (!current()) return;
      started = transition.scenes.map((scene) =>
        Animated.timing(scene.position, {
          toValue:
            scene.page === transition.page
              ? 0
              : -transition.direction * transition.width,
          duration: 240,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: Platform.OS !== "web",
        }),
      );
      animations.current = started;
      // A cancellation within the same generation must still leave the
      // requested page visible. Superseded transitions fail current().
      Animated.parallel(started).start(complete);
    });
    return () => {
      cancelAnimationFrame(frame);
      started.forEach((animation) => animation.stop());
    };
  }, [scenes]);

  return (
    <View
      style={styles.viewport}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      {scenes.map((scene) => {
        const active = scene.page === page && interactive;
        return (
          <Animated.View
            key={scene.page}
            testID={`mobile-page-${scene.page}`}
            pointerEvents={active ? "auto" : "none"}
            accessibilityElementsHidden={!active}
            importantForAccessibility={active ? "auto" : "no-hide-descendants"}
            {...webA11y({ hidden: !active })}
            {...(Platform.OS === "web" ? { inert: !active } : {})}
            style={[
              StyleSheet.absoluteFillObject,
              { transform: [{ translateX: scene.position }] },
            ]}
          >
            {renderPage(scene.page, active)}
          </Animated.View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  viewport: { flex: 1, minHeight: 0, overflow: "hidden" },
});
