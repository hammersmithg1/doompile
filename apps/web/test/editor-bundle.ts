import type { BuildOptions } from 'esbuild';

// These iframe fixtures run without Next. Resolve shared React Native views
// through the same browser implementation as apps/web/next.config.ts.
export const editorBundle = {
  bundle: true,
  write: false,
  platform: 'browser',
  jsx: 'automatic',
  alias: { 'react-native': 'react-native-web' },
  define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
} as const satisfies BuildOptions;
