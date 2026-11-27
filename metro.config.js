const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config');
const path = require('node:path');
const macos = process.env.DOOMPILE_NATIVE_PLATFORM === 'macos';
const reactNativePath = path.dirname(require.resolve(macos ? 'react-native-macos/package.json' : 'react-native/package.json'));

module.exports = mergeConfig(getDefaultConfig(__dirname), {
  resolver: {
    platforms: ['ios', 'macos', 'native'],
    blockList: [/\/releases\//, /\/runtime\//, /\/\.agents\//, /\/\.next[^/]*\//, /\/apps\/(ios|macos)\/(Pods|build|DerivedData|dist|Doompile\/Bundle)\//],
    resolveRequest(context, moduleName, platform) {
      if (moduleName === 'react-native' || moduleName.startsWith('react-native/')) {
        const suffix = moduleName.slice('react-native'.length);
        return context.resolveRequest(context, reactNativePath + (suffix || '/index.js'), platform);
      }
      return context.resolveRequest(context, moduleName, platform);
    },
  },
});
