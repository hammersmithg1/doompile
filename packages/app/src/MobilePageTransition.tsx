import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Platform, StyleSheet, View } from "react-native";
import type { AppPage } from "./navigation";
import { webA11y } from "./Ui";
import { useReducedMotion } from "./useReducedMotion";

const order: AppPage[] = ["profile", "notes", "daily", "tasks"];
type Scene = { page: AppPage; position: Animated.Value };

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
  const generation = useRef(0);
  const animations = useRef<Animated.CompositeAnimation[]>([]);

  useEffect(() => {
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
    const next = outgoing ? [outgoing, incoming] : [incoming];
    scenesRef.current = next;
    setScenes(next);
    previous.current = page;

    const complete = () => {
      if (generation.current !== token) return;
      incoming.position.setValue(0);
      scenesRef.current = [incoming];
      setScenes([incoming]);
    };
    if (reduced || width <= 0 || !outgoing) {
      complete();
      return;
    }
    animations.current = next.map((scene) =>
      Animated.timing(scene.position, {
        toValue: scene.page === page ? 0 : -direction * width,
        duration: 240,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: Platform.OS !== "web",
      }),
    );
    Animated.parallel(animations.current).start(({ finished }) => {
      if (finished) complete();
    });
    return () => {
      ++generation.current;
      animations.current.forEach((animation) => animation.stop());
    };
  }, [page, reduced, width]);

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
