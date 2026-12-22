// Adds the iOS share extension in `native/share-extension` as its own target, on every prebuild.
const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod, withXcodeProject } = require("expo/config-plugins");
const plist = require("@expo/plist").default;

const NAME = "ShareExtension";
const DEPLOYMENT_TARGET = "16.4";

const appGroup = (config) => `group.${config.ios.bundleIdentifier}`;

const infoPlist = (config) => ({
  CFBundleDevelopmentRegion: "ko",
  CFBundleDisplayName: config.name,
  CFBundleExecutable: "$(EXECUTABLE_NAME)",
  CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
  CFBundleInfoDictionaryVersion: "6.0",
  CFBundleName: "$(PRODUCT_NAME)",
  CFBundlePackageType: "XPC!",
  CFBundleShortVersionString: "$(MARKETING_VERSION)",
  CFBundleVersion: "$(CURRENT_PROJECT_VERSION)",
  BrainAppGroup: appGroup(config),
  // Plain http reaches only a server on this machine, which the app allows in development builds alone.
  NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
  NSExtension: {
    NSExtensionPointIdentifier: "com.apple.share-services",
    NSExtensionPrincipalClass: "$(PRODUCT_MODULE_NAME).ShareViewController",
    NSExtensionAttributes: {
      NSExtensionJavaScriptPreprocessingFile: "Preprocess",
      NSExtensionActivationRule: {
        NSExtensionActivationSupportsText: true,
        NSExtensionActivationSupportsWebURLWithMaxCount: 1,
        NSExtensionActivationSupportsWebPageWithMaxCount: 1,
        NSExtensionActivationSupportsImageWithMaxCount: 10,
        NSExtensionActivationSupportsFileWithMaxCount: 10,
      },
    },
  },
});

const sharedSessionSources = ["SharedSession.swift", "SessionOAuth.swift"];
const sources = (projectRoot) => [...fs.readdirSync(path.join(projectRoot, "native", "share-extension")), ...sharedSessionSources].sort();

const withFiles = (config) =>
  withDangerousMod(config, [
    "ios",
    async (mod) => {
      const from = path.join(mod.modRequest.projectRoot, "native", "share-extension");
      const to = path.join(mod.modRequest.platformProjectRoot, NAME);
      fs.mkdirSync(to, { recursive: true });
      for (const file of sources(mod.modRequest.projectRoot)) {
        const directory = sharedSessionSources.includes(file) ? path.join(mod.modRequest.projectRoot, "modules", "shared-session", "ios") : from;
        fs.copyFileSync(path.join(directory, file), path.join(to, file));
      }
      fs.writeFileSync(path.join(to, "Info.plist"), plist.build(infoPlist(mod)));
      fs.writeFileSync(path.join(to, `${NAME}.entitlements`), plist.build({ "com.apple.security.application-groups": [appGroup(mod)] }));
      return mod;
    },
  ]);

const withTarget = (config) =>
  withXcodeProject(config, (mod) => {
    const project = mod.modResults;
    if (project.pbxTargetByName(NAME)) return mod;
    const objects = project.hash.project.objects;
    // The library writes a target dependency only into sections that exist.
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};

    const files = sources(mod.modRequest.projectRoot);
    const swift = files.filter((file) => file.endsWith(".swift"));
    const resources = files.filter((file) => !file.endsWith(".swift"));
    const target = project.addTarget(NAME, "app_extension", NAME, `${mod.ios.bundleIdentifier}.share`);

    const group = project.addPbxGroup([...files, "Info.plist", `${NAME}.entitlements`], NAME, NAME);
    project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
    project.addBuildPhase(swift, "PBXSourcesBuildPhase", "Sources", target.uuid);
    project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);
    project.addBuildPhase(resources, "PBXResourcesBuildPhase", "Resources", target.uuid);

    const settings = {
      APPLICATION_EXTENSION_API_ONLY: "YES",
      CLANG_ENABLE_MODULES: "YES",
      CODE_SIGN_ENTITLEMENTS: `${NAME}/${NAME}.entitlements`,
      CODE_SIGN_STYLE: "Automatic",
      CURRENT_PROJECT_VERSION: `"${mod.ios.buildNumber ?? "1"}"`,
      GENERATE_INFOPLIST_FILE: "NO",
      INFOPLIST_FILE: `${NAME}/Info.plist`,
      IPHONEOS_DEPLOYMENT_TARGET: DEPLOYMENT_TARGET,
      MARKETING_VERSION: `"${mod.version}"`,
      PRODUCT_BUNDLE_IDENTIFIER: `"${mod.ios.bundleIdentifier}.share"`,
      SWIFT_VERSION: "5.0",
      TARGETED_DEVICE_FAMILY: '"1"',
      ...(mod.ios.appleTeamId ? { DEVELOPMENT_TEAM: mod.ios.appleTeamId } : {}),
    };
    for (const configuration of Object.values(project.pbxXCBuildConfigurationSection())) {
      if (configuration.buildSettings?.PRODUCT_NAME !== `"${NAME}"`) continue;
      Object.assign(configuration.buildSettings, settings, configuration.name === "Debug" ? { SWIFT_OPTIMIZATION_LEVEL: '"-Onone"' } : {});
    }
    return mod;
  });

module.exports = (config) => {
  return withTarget(withFiles(config));
};
