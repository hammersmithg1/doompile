import { useEffect, useRef, useState } from "react";
import { AppState, NativeModules, Platform } from "react-native";
import { receiveSharedItems, type SharedInboxBridge } from "./shared-inbox";
import type { NotesRepository } from "./repository";
import type { Photos } from "./photos";

const bridge: SharedInboxBridge | undefined = Platform.OS === "ios" ? NativeModules.DPSharedInbox : undefined;

export function clearSharedDestination() {
  void bridge?.bind("").catch(() => {});
}

export function useSharedInbox(
  repository: NotesRepository,
  photos: Photos,
  ready: boolean,
  enabled: boolean,
) {
  const [error, setError] = useState("");
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    if (!ready || !bridge || !enabled) return;
    let active = true;
    let busy = false;
    let pending = false;
    const consume = async () => {
      if (busy) {
        pending = true;
        return;
      }
      busy = true;
      try {
        do {
          pending = false;
          await bridge.bind(repository.key);
          await receiveSharedItems(bridge, repository, photos, () => active);
          if (active) setError("");
        } while (active && pending);
      } catch {
        if (active)
          setError(
            "Не удалось принять отправленное через «Поделиться». Проверь место на устройстве и повтори.",
          );
      } finally {
        busy = false;
      }
    };
    refresh.current = () => {
      void consume();
    };
    void consume();
    const subscription = AppState.addEventListener("change", (status) => {
      if (status === "active") void consume();
    });
    return () => {
      active = false;
      refresh.current = () => {};
      subscription.remove();
    };
  }, [repository, photos, ready, enabled]);
  return { error, retry: () => refresh.current() };
}
