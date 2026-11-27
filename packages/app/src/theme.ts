import designTokens from "../../design/tokens.json";

export type AppColors = {
  [Key in keyof typeof designTokens.colors]: string;
};

export function appColors(dark: boolean): AppColors {
  return Object.fromEntries(
    Object.entries(designTokens.colors).map(([name, values]) => [
      name,
      values[dark ? 1 : 0],
    ]),
  ) as AppColors;
}

export const appLayout = {
  splitAt: 800,
  sidebarWidth: 320,
  contentWidth: 760,
  minTouchTarget: 44,
} as const;
