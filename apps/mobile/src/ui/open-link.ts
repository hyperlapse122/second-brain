import * as WebBrowser from "expo-web-browser";
import { Linking } from "react-native";
import { showToast } from "../data/toast";

/** A web page opens in the in-app browser; a mail address goes to the mail app. */
export function openExternal(url: string): void {
  const open = /^https?:\/\//i.test(url) ? WebBrowser.openBrowserAsync(url) : Linking.openURL(url);
  open.catch(() => showToast("링크를 열 수 없어요."));
}
