import type { SFSymbol } from "expo-symbols";
import type { ImageSourcePropType } from "react-native";

/** Icons for native bar items: SF Symbol names on iOS, Material Symbols drawables on Android (`icons.android.ts`). */
export const barIcons: Record<"compose" | "filter" | "settings" | "more" | "share" | "close" | "done", SFSymbol | ImageSourcePropType> = {
  compose: "square.and.pencil",
  filter: "line.3.horizontal.decrease",
  settings: "gearshape",
  more: "ellipsis",
  share: "square.and.arrow.up",
  close: "xmark",
  done: "checkmark",
};

export { symbols, type SymbolName } from "./icons.shared";
