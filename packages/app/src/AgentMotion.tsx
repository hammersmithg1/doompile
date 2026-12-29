import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, AppState, Easing, Platform, Text, View } from "react-native";
import { s, usePalette } from "./AgentUI";
import type { AgentControls } from "./agent-client";
import type { AgentThread, VoidIdentity } from "./agents";
import { AgentAvatar } from "./AgentIdentity";
import { Reply } from "./AgentReply";
import { useReducedMotion } from "./useReducedMotion";
const useNativeDriver = Platform.OS !== "web";
export function Reveal({ children, motion = true }: { children: ReactNode; motion?: boolean }) {
  const progress = useRef(new Animated.Value(motion ? 0 : 1)).current;
  useEffect(() => {
    if (!motion) {
      progress.setValue(1);
      return;
    }
    const action = Animated.timing(progress, {
      toValue: 1,
      duration: 190,
      easing: Easing.out(Easing.cubic),
      useNativeDriver,
      isInteraction: false,
    });
    action.start();
    return () => action.stop();
  }, [progress, motion]);
  return (
    <Animated.View
      style={{
        opacity: progress,
        transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [5, 0] }) }],
      }}
    >
      {children}
    </Animated.View>
  );
}
function Pulse() {
  const c = usePalette();
  const reduced = useReducedMotion();
  const wave = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduced) return;
    const animation = Animated.loop(
      Animated.timing(wave, {
        toValue: 1,
        duration: 1250,
        easing: Easing.linear,
        useNativeDriver,
        isInteraction: false,
      }),
    );
    animation.start();
    return () => animation.stop();
  }, [reduced, wave]);
  return (
    <View style={[s.inline, { gap: 3 }]}>
      {[0, 1, 2].map((n) => (
        <Animated.View
          key={n}
          style={{
            width: 5,
            height: 5,
            borderRadius: 3,
            backgroundColor: c.accent,
            opacity: reduced
              ? 0.65
              : wave.interpolate({
                  inputRange: [0, 0.16 + n * 0.17, 0.32 + n * 0.17, 0.48 + n * 0.17, 1],
                  outputRange: [0.38, 0.38, 1, 0.38, 0.38],
                }),
          }}
        />
      ))}
    </View>
  );
}
export function AgentByline({ identity, caption }: { identity: VoidIdentity; caption?: string }) {
  const c = usePalette();
  return (
    <View style={s.inline}>
      <AgentAvatar identity={identity} size={24} />
      <Text numberOfLines={1} style={{ fontWeight: "600", color: c.text, fontSize: 13, flexShrink: 1 }}>
        {identity.name}
      </Text>
      {caption && <Text style={{ color: c.muted, fontSize: 11 }}>{caption}</Text>}
    </View>
  );
}
export function LiveTurn({
  thread,
  identity,
  open,
  origin,
  send,
}: {
  thread: AgentThread;
  identity: VoidIdentity;
  open: (id: string) => void;
  origin: string;
  send: AgentControls["send"];
}) {
  const [text, set] = useState("");
  const c = usePalette();
  useEffect(() => {
    set("");
    if (thread.status !== "running") return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (
        Platform.OS === "web" ? document.visibilityState === "visible" : AppState.currentState === "active"
      ) {
        try {
          const next = await send<string>("progress", thread.id);
          if (active && typeof next === "string") set(next);
        } catch {
          /* The regular snapshot supplies terminal errors and durable events. */
        }
      }
      if (active) timer = setTimeout(() => void poll(), 420);
    };
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [thread.id, thread.status, send]);
  const label =
    thread.status === "device"
      ? "Жду ответа приложения"
      : thread.status === "queued"
        ? "В очереди"
        : text
          ? "Пишу ответ"
          : "Работаю";
  return (
    <View testID="agent-live" style={{ gap: 9 }}>
      {!!text && (
        <>
          <AgentByline identity={identity} />
          <Reply text={text} open={open} origin={origin} />
        </>
      )}
      <View style={[s.inline, { minHeight: 25, gap: 9 }]}>
        <Pulse />
        <Text style={{ fontSize: 13, color: c.muted }}>{label}</Text>
      </View>
    </View>
  );
}
