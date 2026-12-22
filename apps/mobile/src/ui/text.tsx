import { Platform, Text, type TextProps, type TextStyle } from "react-native";
import { useTheme, type Theme } from "./theme";

const ios = {
  title: { fontSize: 22, lineHeight: 28, fontWeight: "700" },
  headline: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  body: { fontSize: 17, lineHeight: 24 },
  callout: { fontSize: 15, lineHeight: 20 },
  footnote: { fontSize: 13, lineHeight: 18 },
} satisfies Record<string, TextStyle>;

const android: typeof ios = {
  title: { fontSize: 22, lineHeight: 28, fontWeight: "700" },
  headline: { fontSize: 16, lineHeight: 24, fontWeight: "600" },
  body: { fontSize: 16, lineHeight: 24 },
  callout: { fontSize: 14, lineHeight: 20 },
  footnote: { fontSize: 12, lineHeight: 16 },
};

export const typography = Platform.OS === "ios" ? ios : android;

// Each size follows its own Dynamic Type curve.
const ramp = { title: "title2", headline: "headline", body: "body", callout: "subheadline", footnote: "footnote" } as const;

export type Variant = keyof typeof ios;
export type Tone = "text" | "secondary" | "tertiary" | "accent" | "destructive";

export function Txt({ variant = "body", tone = "text", style, ...props }: TextProps & { variant?: Variant; tone?: Tone }) {
  const theme: Theme = useTheme();
  // Korean wraps between words, not between the syllables of one.
  return <Text dynamicTypeRamp={ramp[variant]} lineBreakStrategyIOS="hangul-word" {...props} style={[typography[variant], { color: theme[tone] }, style]} />;
}
