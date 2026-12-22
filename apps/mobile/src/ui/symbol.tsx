import { SymbolView } from "expo-symbols";
import { PixelRatio, type ColorValue } from "react-native";
import { symbols, type SymbolName } from "./icons";
import { useTheme } from "./theme";

/** A decorative icon that grows with the text beside it. */
export function SymbolIcon({ name, size = 22, color }: { name: SymbolName; size?: number; color?: ColorValue }) {
  const theme = useTheme();
  const scaled = Math.round(size * Math.min(PixelRatio.getFontScale(), 1.6));
  return <SymbolView name={symbols[name]} size={scaled} tintColor={color ?? theme.accent} importantForAccessibility="no" accessibilityElementsHidden />;
}
