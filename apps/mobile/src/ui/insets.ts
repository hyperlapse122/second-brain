import { createContext, use } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** Which screen edges a pane touches. In the side-by-side layout each pane has one outer edge. */
export const PaneEdges = createContext({ left: true, right: true });

/** Safe area insets of this pane. Left and right differ on iPhone Duo, where the system bars sit on one side. */
export function usePaneInsets() {
  const insets = useSafeAreaInsets();
  const edges = use(PaneEdges);
  return { ...insets, left: edges.left ? insets.left : 0, right: edges.right ? insets.right : 0 };
}
