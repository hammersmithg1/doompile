import type { ReactNode } from "react";

export type BackLayerProps = {
  children: ReactNode;
  background: string;
  onBack: () => void;
  disabled?: boolean;
  covered?: boolean;
  inline?: boolean;
};

// Only the iOS host supplies an interactive edge transition. Keep the web
// and Mac view hierarchy (including the editor's layout parent) unchanged.
export function BackLayer({ children }: BackLayerProps) {
  return <>{children}</>;
}
