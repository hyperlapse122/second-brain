import { SymbolView } from "expo-symbols";
import { PixelRatio, Platform, type ColorValue } from "react-native";
import { symbols, type SymbolName } from "./icons";
import { useTheme } from "./theme";

/** A decorative icon that grows with the text beside it. */
export function SymbolIcon({ name, size = 22, color }: { name: SymbolName; size?: number; color?: ColorValue }) {
  const theme = useTheme();
  const fontScale = PixelRatio.getFontScale();
  const box = Math.round(size * Math.min(fontScale, 1.6));
  // Android draws a symbol as text, which the font scale would enlarge a second time, past its box.
  const glyph = Platform.OS === "android" ? box / fontScale : box;
  return <SymbolView name={symbols[name]} size={glyph} style={{ width: box, height: box }} tintColor={color ?? theme.accent} importantForAccessibility="no" accessibilityElementsHidden />;
}
