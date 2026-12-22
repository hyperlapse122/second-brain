import { Color } from "expo-router";
import { DynamicColorIOS, type ColorValue } from "react-native";

export interface Theme {
  /** Behind grouped content. */
  background: ColorValue;
  /** A row or a card on `background`. */
  surface: ColorValue;
  text: ColorValue;
  secondary: ColorValue;
  tertiary: ColorValue;
  accent: ColorValue;
  onAccent: ColorValue;
  separator: ColorValue;
  destructive: ColorValue;
  /** A quiet fill: a selected row, a chip, a code block. */
  fill: ColorValue;
  ripple: ColorValue;
}

// The violet of the web's theme. PlatformColor and DynamicColorIOS follow light and dark by themselves.
const theme: Theme = {
  background: Color.ios.systemGroupedBackground,
  surface: Color.ios.secondarySystemGroupedBackground,
  text: Color.ios.label,
  secondary: Color.ios.secondaryLabel,
  tertiary: Color.ios.tertiaryLabel,
  accent: DynamicColorIOS({ light: "#7257bd", dark: "#b79cf0" }),
  onAccent: DynamicColorIOS({ light: "#ffffff", dark: "#1d1530" }),
  separator: Color.ios.separator,
  destructive: Color.ios.systemRed,
  fill: Color.ios.tertiarySystemFill,
  ripple: "transparent",
};

export const useTheme = (): Theme => theme;
