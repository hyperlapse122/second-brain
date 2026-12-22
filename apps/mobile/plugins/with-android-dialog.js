// React Native's Alert is an AppCompat dialog, which the template leaves square and teal. This gives it the shape and
// the colours of a Material 3 dialog: the wallpaper's from Android 12, the web theme's violet before that.
const fs = require("node:fs");
const path = require("node:path");
const { withAndroidStyles, withDangerousMod } = require("expo/config-plugins");

const colors = (accent, surface) => `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="brain_accent">${accent}</color>
  <color name="brain_dialog">${surface}</color>
</resources>
`;

const BACKGROUND = `<?xml version="1.0" encoding="utf-8"?>
<inset xmlns:android="http://schemas.android.com/apk/res/android" android:inset="24dp">
  <shape>
    <solid android:color="@color/brain_dialog" />
    <corners android:radius="28dp" />
  </shape>
</inset>
`;

const FILES = {
  "values/brain_colors.xml": colors("#7257bd", "#efecf4"),
  "values-night/brain_colors.xml": colors("#b79cf0", "#2b2930"),
  "values-v31/brain_colors.xml": colors("@android:color/system_accent1_600", "@android:color/system_neutral1_50"),
  "values-night-v31/brain_colors.xml": colors("@android:color/system_accent1_200", "@android:color/system_neutral1_800"),
  "drawable/brain_dialog.xml": BACKGROUND,
};

const withResources = (config) =>
  withDangerousMod(config, [
    "android",
    async (mod) => {
      for (const [name, xml] of Object.entries(FILES)) {
        const file = path.join(mod.modRequest.platformProjectRoot, "app", "src", "main", "res", name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, xml);
      }
      return mod;
    },
  ]);

const item = (name, value) => ({ $: { name }, _: value });

module.exports = (config) =>
  withAndroidStyles(withResources(config), (mod) => {
    const styles = mod.modResults.resources.style.filter((style) => style.$.name !== "BrainDialog");
    const app = styles.find((style) => style.$.name === "AppTheme");
    const ours = ["colorAccent", "alertDialogTheme"];
    app.item = [...app.item.filter((entry) => !ours.includes(entry.$.name)), item("colorAccent", "@color/brain_accent"), item("alertDialogTheme", "@style/BrainDialog")];
    styles.push({
      $: { name: "BrainDialog", parent: "ThemeOverlay.AppCompat.Dialog.Alert" },
      item: [item("colorAccent", "@color/brain_accent"), item("android:windowBackground", "@drawable/brain_dialog")],
    });
    mod.modResults.resources.style = styles;
    return mod;
  });
