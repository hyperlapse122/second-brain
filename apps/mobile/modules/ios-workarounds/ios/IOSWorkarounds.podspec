Pod::Spec.new do |s|
  s.name = "IOSWorkarounds"
  s.version = "1.0.0"
  s.summary = "Fixes for iPhone Duo bugs that React Native libraries have not released yet."
  s.homepage = "https://github.com/react/react-native/pulls"
  s.license = "UNLICENSED"
  s.author = "h82"
  s.source = { git: "" }
  s.platforms = { ios: "16.4" }
  s.source_files = "*.m"
  s.frameworks = "UIKit"
end
