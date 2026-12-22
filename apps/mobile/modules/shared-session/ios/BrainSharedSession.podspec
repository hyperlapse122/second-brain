Pod::Spec.new do |s|
  s.name = 'BrainSharedSession'
  s.version = '1.0.0'
  s.summary = 'Keychain session shared by Second Brain and its share extension'
  s.description = s.summary
  s.license = 'UNLICENSED'
  s.author = 'Second Brain'
  s.homepage = 'https://github.com/hyperlapse122/second-brain'
  s.platform = :ios, '16.4'
  s.source = { :path => '.' }
  s.source_files = '*.swift'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
end
