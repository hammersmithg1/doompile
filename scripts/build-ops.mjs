import { build } from "esbuild";

// Operational backups remain independent of the Next.js application trace.
await build({
  entryPoints: [
    "infra/backup.mjs",
    "infra/restore-s3.mjs",
    "infra/verify-backup.mjs",
    "infra/migrate-s3.mjs",
  ],
  outdir: ".ops-build",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
});
