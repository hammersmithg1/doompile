import { defineConfig } from "@playwright/test";
import candidate from "./playwright.config";

// Keep viewport, browsers and assertions identical to the release suite.
export default defineConfig({
  ...candidate,
  use: { ...candidate.use, trace: process.env.DOOMPILE_TRACE === "1" ? "retain-on-failure" : "off" },
  outputDir: "../../test-results/focus",
  webServer: {
    command: "node --import tsx scripts/mvp-test-server.mjs --focus",
    cwd: "../..",
    url: "http://127.0.0.1:4191/api/health",
    reuseExistingServer: false,
    timeout: 120000,
  },
});
