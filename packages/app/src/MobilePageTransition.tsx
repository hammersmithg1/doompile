import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Platform, StyleSheet, View, type ViewStyle } from "react-native";
import type { AppPage } from "./navigation";
import { webA11y } from "./Ui";
import { useReducedMotion } from "./useReducedMotion";

const order: AppPage[] = ["profile", "notes", "files", "daily", "tasks"];
type Scene = { page: AppPage; position: Animated.Value; visible: boolean };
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
  desktop?: boolean;
  renderPage: (page: AppPage, active: boolean, bodyPosition?: Animated.Value) => ReactNode;
  /** Search keeps the current scene alive while taking keyboard and touch focus. */
  interactive?: boolean;
}

export function MobilePageTransition({
  page,
  renderPage,
  interactive = true,
  desktop = false,
}: MobilePageTransitionProps) {
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const [scenes, setScenes] = useState<Scene[]>(() => [
    { page, position: new Animated.Value(0), visible: true },
  ]);
  const scenesRef = useRef(scenes);
  const previous = useRef(page);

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
    const retained = incoming
      ? scenesRef.current
      : [...scenesRef.current, { page, position: new Animated.Value(0), visible: true }];
    incoming = retained.find((scene) => scene.page === page)!;
    const outgoing = scenesRef.current.find(
      (scene) => scene.page === oldPage && scene.page !== page,
    );
    const animate = !desktop && !interrupted && !reduced && width > 0 && Boolean(outgoing);
    // Retargeting a partly visible incoming page can leave both retained
    // pages offscreen. A rapid sequence settles directly on its last choice.
    incoming.position.setValue(animate ? direction * width : 0);
    // Daily owns a bundled editor. Keep visited pages mounted so returning
    // does not parse its iframe again while the slide is playing.
    const next = (desktop ? [incoming] : retained).map((scene) => ({
      ...scene,
      visible: scene.page === page || (animate && scene.page === oldPage),
    }));
    scenesRef.current = next;
    previous.current = page;
    pending.current = {
      token,
      page,
      scenes: next,
      incoming: next.find((scene) => scene.page === page)!,
      direction,
      width,
      animate,
    };
    setScenes(next);
    return () => {
      ++generation.current;
    };
  }, [page, reduced, width, desktop]);

  useEffect(() => {
    const transition = pending.current;
    if (!transition || transition.scenes !== scenes) return;
    const current = () =>
      pending.current === transition &&
      generation.current === transition.token;
    const complete = () => {
      if (!current()) return;
      pending.current = null;
      transition.incoming.position.setValue(0);
      const settled = transition.scenes.map((scene) => ({
        ...scene,
        visible: scene.page === transition.page,
      }));
      scenesRef.current = settled;
      setScenes(settled);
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
      started = transition.scenes.filter((scene) => scene.visible).map((scene) =>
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
    // WebKit can pause requestAnimationFrame while an editor loses focus
    // or a keyboard changes the viewport. Never leave both pages exposed.
    const settle = Platform.OS === "web" ? setTimeout(complete, 420) : undefined;
    return () => {
      if (settle) clearTimeout(settle);
      cancelAnimationFrame(frame);
      started.forEach((animation) => animation.stop());
    };
  }, [scenes]);

  // The two library views share a stationary selector. Move their lists
  // independently while preserving the original full-page transition elsewhere.
  const insideLibrary = !desktop &&
    scenes.some((scene) => scene.page === "notes" && scene.visible) &&
    scenes.some((scene) => scene.page === "files" && scene.visible);
  return (
    <View
      style={[styles.viewport, Platform.OS === "web" && !desktop && webClip]}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      {scenes.map((scene) => {
        const active = scene.visible && scene.page === page && interactive;
        const slideBody = insideLibrary && scene.visible;
        return (
          <Animated.View
            key={scene.page}
            testID={desktop ? undefined : `mobile-page-${scene.page}`}
            pointerEvents={active ? "auto" : "none"}
            accessibilityElementsHidden={!active}
            importantForAccessibility={active ? "auto" : "no-hide-descendants"}
            {...webA11y({ hidden: !active })}
            {...(Platform.OS === "web" ? { inert: !active } : {})}
            style={[
              StyleSheet.absoluteFillObject,
              !scene.visible && styles.hidden,
              Platform.OS === "web" && !scene.visible && webHidden,
              { zIndex: scene.visible ? 1 : 0 },
              !slideBody && { transform: [{ translateX: scene.position }] },
            ]}
          >
            {renderPage(scene.page, active, slideBody ? scene.position : undefined)}
          </Animated.View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  viewport: { flex: 1, minHeight: 0, overflow: "hidden" },
  hidden: { opacity: 0 },
});
// Keep the editor's viewport intact while excluding inactive web scenes from
// focus and visibility. Native WKWebViews also need their full layout bounds.
const webHidden = { visibility: "hidden" } as unknown as ViewStyle;
// A hidden overflow container can still scroll horizontally when WebKit
// reveals the focused tab while a translated scene extends past the edge.
const webClip = { overflow: "clip" } as unknown as ViewStyle;
