import type { NextConfig } from 'next';
import path from 'node:path';
const distDir = process.env.DOOMPILE_BUILD_DIR || (process.env.DOOMPILE_MOBILE_TEST ? '.next-mobile-tests' : process.env.DOOMPILE_EDITOR_TEST ? '.next-editor-tests' : '.next');
const builds = ['.next', '.next-editor-tests', '.next-mobile-tests', '.next-ui-build', '.next-verify'];
const config: NextConfig = {
  // Personal agent resources live under .agents; keep generated instructions out of the app.
  agentRules: false,
  devIndicators: process.env.DOOMPILE_MOBILE_TEST || process.env.DOOMPILE_EDITOR_TEST ? false : undefined,
  output: 'standalone',
  transpilePackages: ['react-native-web'],
  webpack(config) {
    config.resolve.alias = { ...config.resolve.alias, 'react-native$': 'react-native-web' };
    return config;
  },
  // Keep native clients on the origin API while exposing the web entry at /doompile.
  async rewrites() { return [{ source: '/doompile', destination: '/' }]; },
  env: { NEXT_PUBLIC_DOOMPILE_RELEASE: process.env.DOOMPILE_RELEASE || process.env.DOOMPILE_BUILD_COMMIT || process.env.GITHUB_SHA || 'development' },
  distDir,
  // The dynamic media path otherwise traces local uploads and static/media from older builds.
  outputFileTracingExcludes: {
    '/*': [
      ...builds.filter(name => name !== distDir).map(name => name + '/**/*'),
      'data/**/*', '../../data/**/*', '../../runtime/**/*', '../../.agents/**/*', '../../releases/**/*',
    ],
  },
  outputFileTracingRoot: path.join(import.meta.dirname, '../..'),
  turbopack: {
    root: path.join(import.meta.dirname, '../..'),
    resolveAlias: { 'react-native': 'react-native-web' },
  },
  serverExternalPackages: ['node:sqlite', '@aws-sdk/client-s3', '@aws-sdk/lib-storage', 'jose'],
};
export default config;
