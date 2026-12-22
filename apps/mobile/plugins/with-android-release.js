// `allowBackup: false` stops cloud backup, but Android 12+ still copies an app's files to a new phone unless the
// extraction rules say not to.
const fs = require("node:fs");
const path = require("node:path");
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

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
  withAndroidManifest(withRules(config), (mod) => {
    AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults).$["android:dataExtractionRules"] = "@xml/brain_data_extraction_rules";
    return mod;
  });
