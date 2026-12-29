import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const mode = process.argv[2] || "web";
if (!["web", "checks", "ui", "native", "all"].includes(mode)) throw new Error("Usage: npm run verify -- [web|checks|ui|native|all]");
function run(command, args, env = {}) {
  console.log(`\n> ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { stdio: "inherit", env: { ...process.env, ...env } });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
run("npm", ["run", "shared:check"]);
run("node", ["scripts/check-design.mjs"]);
if (mode === "web" || mode === "checks" || mode === "all") {
  run("npm", ["run", "editor:build"]);
  run("npm", ["run", "typecheck"]);
  run("npm", ["test"]);
  run("npm", ["ci", "--prefix", "infra/agent", "--omit=dev", "--ignore-scripts", "--no-audit"]);
  run("node", ["infra/agent/node_modules/@anthropic-ai/claude-code/install.cjs"]);
  run("node", ["--test", "infra/agent/codex.test.mjs", "infra/agent/void.test.mjs"]);
  run("python3", ["-m", "unittest", "discover", "-s", "infra", "-p", "*test.py"]);
}
// Hosted CI runs checks and UI in parallel. The UI job builds and exercises the standalone server.
if (mode === "web" || mode === "all") {
  run("node", ["node_modules/next/dist/bin/next", "build", "apps/web", "--webpack"], { DOOMPILE_BUILD_DIR: ".next-verify" });
}
if (mode === "ui" || mode === "all") {
  run("npm", ["run", "test:ui", ...(process.env.CI ? ["--", "--reporter=line"] : [])], {
    DOOMPILE_VERIFIED_BUILD_ID: mode === "all" && !process.env.CI ? readFileSync("apps/web/.next-verify/BUILD_ID", "utf8").trim() : "",
  });
}
if (mode === "native" || mode === "all") {
  if (process.platform !== "darwin") throw new Error("Native checks need macOS/Xcode; run the iOS and macOS candidate workflows.");
  run("bash", ["scripts/verify-native.sh"]);
}
