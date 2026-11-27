const macos = process.env.DOOMPILE_NATIVE_PLATFORM === 'macos';
module.exports = {
  reactNativePath: macos ? './node_modules/react-native-macos' : './node_modules/react-native',
  dependencies: {
    'react-native': {platforms: {macos: null}},
    'react-native-macos': {platforms: {ios: null}},
  },
  project: {
    ios: {sourceDir: './apps/ios'},
    macos: {sourceDir: './apps/macos'},
  },
};
