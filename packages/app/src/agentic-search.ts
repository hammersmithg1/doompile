export const agenticSearchProviders = [
  { id: "system", label: "Как в Safari" },
  { id: "chatgpt", label: "ChatGPT" },
  { id: "claude", label: "Claude" },
  { id: "perplexity", label: "Perplexity" },
  { id: "google", label: "Google" },
  { id: "yandex", label: "Яндекс" },
  { id: "alice", label: "Алиса" },
  { id: "giga", label: "GigaChat" },
] as const;

export type AgenticSearchProvider = typeof agenticSearchProviders[number]["id"];

export interface AgenticSearchSettings {
  provider: AgenticSearchProvider;
  extensionEnabled?: boolean | null;
  settingsLinkSupported?: boolean;
}

export interface AgenticSearchControls extends AgenticSearchSettings {
  loading: boolean;
  busy: boolean;
  error?: string;
  onChange: (provider: AgenticSearchProvider) => void;
  onOpenSettings: () => void;
}

export function agenticSearchProviderLabel(provider: AgenticSearchProvider) {
  return agenticSearchProviders.find((item) => item.id === provider)?.label ?? "Как в Safari";
}
