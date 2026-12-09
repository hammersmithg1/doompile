import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, NativeModules, Platform } from "react-native";
import type { AgenticSearchControls, AgenticSearchProvider, AgenticSearchSettings } from "./agentic-search";

type AgenticSearchBridge = {
  getSettings(): Promise<AgenticSearchSettings>;
  setProvider(provider: AgenticSearchProvider): Promise<AgenticSearchSettings>;
  openSettings(): Promise<void>;
};

function settingsErrorMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error
    && typeof error.message === "string" && error.message.trim()) return error.message;
  return Platform.OS === "macos"
    ? "Откройте Safari → Настройки → Расширения → Agentic Search."
    : "Откройте Настройки → Приложения → Safari → Расширения → Agentic Search.";
}

export function useAgenticSearch(): AgenticSearchControls | undefined {
  const [bridge] = useState<AgenticSearchBridge | undefined>(() =>
    Platform.OS === "ios" || Platform.OS === "macos" ? NativeModules.DPAgenticSearch : undefined,
  );
  const [settings, setSettings] = useState<AgenticSearchSettings>({ provider: "system", settingsLinkSupported: false });
  const [loading, setLoading] = useState(Boolean(bridge));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const revision = useRef(0);
  const writing = useRef(false);
  const openingSettings = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    if (!bridge) return;
    const refresh = async () => {
      if (writing.current) return;
      const request = ++revision.current;
      try {
        const next = await bridge.getSettings();
        if (mounted.current && request === revision.current) {
          setSettings(next);
          setError(undefined);
        }
      } catch {
        if (mounted.current && request === revision.current) setError("Не удалось загрузить настройку поиска.");
      } finally {
        if (mounted.current && request === revision.current) setLoading(false);
      }
    };
    void refresh();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => {
      mounted.current = false;
      subscription.remove();
    };
  }, [bridge]);

  const onChange = useCallback((provider: AgenticSearchProvider) => {
    if (!bridge || writing.current || provider === settings.provider) return;
    writing.current = true;
    const request = ++revision.current;
    setBusy(true);
    setError(undefined);
    void bridge.setProvider(provider).then((next) => {
      if (mounted.current && request === revision.current) setSettings(next);
    }).catch(() => {
      if (mounted.current) setError("Не удалось сохранить настройку поиска. Попробуйте ещё раз.");
    }).finally(() => {
      writing.current = false;
      if (mounted.current) {
        setBusy(false);
        setLoading(false);
      }
    });
  }, [bridge, settings.provider]);

  const onOpenSettings = useCallback(() => {
    if (!bridge || openingSettings.current) return;
    openingSettings.current = true;
    setError(undefined);
    void bridge.openSettings().catch((failure: unknown) => {
      if (mounted.current) setError(settingsErrorMessage(failure));
    }).finally(() => {
      openingSettings.current = false;
    });
  }, [bridge]);

  return bridge ? { ...settings, loading, busy, error, onChange, onOpenSettings } : undefined;
}
