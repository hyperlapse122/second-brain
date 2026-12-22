import { useEffect, useState, type ReactNode } from "react";
import { Keyboard, KeyboardAvoidingView, Platform, type StyleProp, type ViewStyle } from "react-native";

/**
 * KeyboardAvoidingView, on only while a keyboard with a height is up.
 *
 * An unfolding iPhone Duo can report a keyboard of no height above the screen. The view then pads itself past its own
 * height, grows, and pads again without end, which keeps JavaScript busy for good.
 */
export function AboveKeyboard({ style, children }: { style: StyleProp<ViewStyle>; children: ReactNode }) {
  const [up, setUp] = useState(() => (Keyboard.metrics()?.height ?? 0) > 0);
  useEffect(() => {
    const ios = Platform.OS === "ios";
    const shown = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", (event) => setUp(event.endCoordinates.height > 0));
    const hidden = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () => setUp(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return (
    <KeyboardAvoidingView behavior="padding" enabled={up} style={style}>
      {children}
    </KeyboardAvoidingView>
  );
}
