import { useSyncExternalStore } from "react";
import { Appearance } from "react-native";
import designTokens from "../../design/tokens.json";

const subscribeToAppearance = (onStoreChange: () => void) => {
  const subscription = Appearance.addChangeListener(onStoreChange);
  return () => subscription.remove();
};

// Read the current value on every render, including renders caused by layout.
// RN Web's state-based hook can retain an older value if a change is missed.
export function useAppColorScheme() {
  return useSyncExternalStore(subscribeToAppearance, Appearance.getColorScheme, () => null);
}

export type AppColors = {
  [Key in keyof typeof designTokens.colors]: string;
};

function palette(dark: boolean): AppColors {
  return Object.fromEntries(
    Object.entries(designTokens.colors).map(([name, values]) => [name, values[dark ? 1 : 0]]),
  ) as AppColors;
}

const lightColors = palette(false);
const darkColors = palette(true);
export function appColors(dark: boolean): AppColors {
  return dark ? darkColors : lightColors;
}

// A paper-coloured working surface in light mode. On dark desktops the
// darker shade stays behind the content and the elevated panes stay lighter.
export function desktopCanvas(colors: AppColors) {
  return colors === darkColors ? colors.background : colors.surface;
}
export function desktopPanel(colors: AppColors) {
  return colors === darkColors ? colors.surface : colors.background;
}

export const appLayout = {
  splitAt: 800,
  sidebarWidth: 320,
  contentWidth: 760,
  minTouchTarget: 44,
} as const;
