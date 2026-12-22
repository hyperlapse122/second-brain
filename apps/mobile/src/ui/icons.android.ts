import close from "@expo/material-symbols/close.xml";
import compose from "@expo/material-symbols/edit_square.xml";
import done from "@expo/material-symbols/check.xml";
import filter from "@expo/material-symbols/filter_list.xml";
import more from "@expo/material-symbols/more_vert.xml";
import settings from "@expo/material-symbols/settings.xml";
import share from "@expo/material-symbols/share.xml";
import type { barIcons as Shape } from "./icons";

export const barIcons: typeof Shape = { compose, filter, settings, more, share, close, done };

export { symbols, type SymbolName } from "./icons.shared";
