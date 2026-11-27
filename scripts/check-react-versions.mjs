import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const react = require('react/package.json').version;
const dom = require('react-dom/package.json').version;
if (root.dependencies.react !== react || root.dependencies['react-dom'] !== dom || react !== dom) {
  throw new Error('Pin React and React DOM to the same exact version and run npm ci.');
}
for (const runtime of ['react-native', 'react-native-macos']) {
  const directory = path.dirname(require.resolve(`${runtime}/package.json`));
  const renderer = await readFile(path.join(directory, 'Libraries/Renderer/implementations/ReactFabric-prod.js'), 'utf8');
  const version = /reconcilerVersion:\s*["']([^"']+)["']/.exec(renderer)?.[1];
  if (!version || version !== react) throw new Error(`${runtime} renderer ${version || 'unknown'} requires matching React; installed ${react}.`);
}
console.log(`React ${react}: web, iOS and macOS renderers match.`);
