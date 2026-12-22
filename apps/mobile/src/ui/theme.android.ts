import { Color } from "expo-router";
import { useColorScheme, type ColorSchemeName } from "react-native";
import type { Theme } from "./theme";

export type { Theme };

// Material 3 colours from the wallpaper. They are read when built, so a change of light and dark builds them again;
// the scheme is a parameter so the compiler's cache is keyed on it.
const build = (scheme: ColorSchemeName | null | undefined): Theme => {
  const dynamic = Color.android.dynamic;
  return {
    background: dynamic.surface,
    surface: dynamic.surfaceContainer,
    text: dynamic.onSurface,
    secondary: dynamic.onSurfaceVariant,
    tertiary: dynamic.outline,
    accent: dynamic.primary,
    onAccent: dynamic.onPrimary,
    separator: dynamic.outlineVariant,
    destructive: dynamic.error,
    fill: dynamic.secondaryContainer,
    ripple: scheme === "dark" ? "#ffffff1f" : "#0000001f",
  };
};

export const useTheme = (): Theme => build(useColorScheme());
