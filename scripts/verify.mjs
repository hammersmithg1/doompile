import { spawnSync } from "node:child_process";

const mode = process.argv[2] || "web";
if (!["web", "ui", "native", "all"].includes(mode)) throw new Error("Usage: npm run verify -- [web|ui|native|all]");
function run(command, args, env = {}) {
  console.log(`\n> ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { stdio: "inherit", env: { ...process.env, ...env } });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
run("npm", ["run", "shared:check"]);
run("node", ["scripts/check-design.mjs"]);
if (mode === "web" || mode === "all") {
  run("npm", ["run", "editor:build"]);
  run("npm", ["run", "typecheck"]);
  run("npm", ["test"]);
  run("python3", ["-m", "unittest", "discover", "-s", "infra", "-p", "*test.py"]);
  run("node", ["node_modules/next/dist/bin/next", "build", "apps/web", "--webpack"], { DOOMPILE_BUILD_DIR: ".next-verify" });
}
if (mode === "ui" || mode === "all") {
  run("npm", ["run", "test:ui", ...(process.env.CI ? ["--", "--reporter=line"] : [])]);
}
if (mode === "native" || mode === "all") {
  if (process.platform !== "darwin") throw new Error("Native checks need macOS/Xcode; run the iOS and macOS candidate workflows.");
  run("bash", ["scripts/verify-native.sh"]);
}
