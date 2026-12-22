// What only a release build of the app needs.
const fs = require("node:fs");
const path = require("node:path");
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

// R8 strips the constructor WorkManager's database is built with, and the app then dies at launch.
// Remove once expo-background-task ships the rule itself (expo/expo#52414, not in 58.0.15).
const KEEP_ROOM = "-keep class * extends androidx.room.RoomDatabase { <init>(); }";

const withKeepRules = (config) =>
  withDangerousMod(config, [
    "android",
    async (mod) => {
      const file = path.join(mod.modRequest.platformProjectRoot, "app", "proguard-rules.pro");
      const rules = fs.readFileSync(file, "utf8");
      if (!rules.includes(KEEP_ROOM)) fs.writeFileSync(file, `${rules}\n${KEEP_ROOM}\n`);
      return mod;
    },
  ]);

// `allowBackup: false` stops cloud backup, but Android 12+ still copies an app's files to a new phone unless the
// extraction rules say not to.
const DOMAINS = ["root", "file", "database", "sharedpref", "external"];
const excludes = DOMAINS.map((domain) => `    <exclude domain="${domain}" path="." />`).join("\n");

const RULES = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup>
${excludes}
  </cloud-backup>
  <device-transfer>
${excludes}
  </device-transfer>
</data-extraction-rules>
`;

const withRules = (config) =>
  withDangerousMod(config, [
    "android",
    async (mod) => {
      const folder = path.join(mod.modRequest.platformProjectRoot, "app", "src", "main", "res", "xml");
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, "brain_data_extraction_rules.xml"), RULES);
      return mod;
    },
  ]);

module.exports = (config) =>
  withAndroidManifest(withKeepRules(withRules(config)), (mod) => {
    AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults).$["android:dataExtractionRules"] = "@xml/brain_data_extraction_rules";
    return mod;
  });
