import { spawn, execFileSync } from "node:child_process";
import { lstat, readFile, readdir, realpath, rename, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { uuidPattern } from "../packages/app/src/daily";
import { previewServer, type ProbeCommand } from "./preview-media-server";

// Only this runner receives the one-time account UUID. The two session tokens
// live in the parent and travel to the temporary CLI over stdin, never argv.
const prepareDriver = `
import plistlib, sys
from pathlib import Path
src, dst, owner = sys.argv[1:]
data = plistlib.loads(Path(src).read_bytes())
targets = []
def visit(value):
    if isinstance(value, dict):
        if 'TestBundlePath' in value: targets.append(value)
        for child in value.values(): visit(child)
    elif isinstance(value, list):
        for child in value: visit(child)
visit(data)
if len(targets) != 1: sys.exit(1)
targets[0].setdefault('TestingEnvironmentVariables', {})['DOOMPILE_PREVIEW_AUDIO_OWNER'] = owner
Path(dst).write_bytes(plistlib.dumps(data))
`;

function command(input: ProbeCommand): Promise<{ marked?: boolean; error?: string; asset?: unknown }> {
  return new Promise((resolve, reject) => {
    const child = spawn(join(process.env.RUNNER_TEMP!, "preview-upload"), [], {
      timeout: 25000, stdio: ["pipe", "pipe", "ignore"],
    });
    let text = "";
    child.stdout.on("data", data => { text += data; });
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.once("close", code => {
      if (code !== 0) return reject(new Error("Native upload probe failed"));
      try { resolve(JSON.parse(text)); } catch { reject(new Error("No upload response")); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

let stage = "environment";

async function probe() {
  const { PREVIEW_PLATFORM, PREVIEW_SCENARIO, PREVIEW_SIMULATOR: device,
    RUNNER_TEMP, PREVIEW_PRODUCTS, GITHUB_ACTIONS } = process.env;
  const source = resolve(process.argv[2] ?? "");
  if (GITHUB_ACTIONS !== "true" || process.platform !== "darwin" || PREVIEW_PLATFORM !== "ios" ||
    PREVIEW_SCENARIO !== "meeting" || !device || !uuidPattern.test(device.toLowerCase()) ||
    !RUNNER_TEMP || !PREVIEW_PRODUCTS || dirname(source) !== resolve(PREVIEW_PRODUCTS) ||
    basename(source) !== "DoompilePreview-ios.xctestrun") throw new Error("Missing isolated preview environment");
  const driver = join(PREVIEW_PRODUCTS, "VoiceTest.xctestrun");
  const done = join(RUNNER_TEMP, "preview-audio-done");
  stage = "server";
  const server = await previewServer(RUNNER_TEMP);
  let stop = false;
  process.once("SIGTERM", () => { stop = true; });
  try {
    stage = "runner";
    execFileSync("python3", ["-c", prepareDriver, source, driver + ".tmp", server.owner], { stdio: "ignore" });
    await rename(driver + ".tmp", driver);
    stage = "simulator";
    const completed = new Set<string>();
    const started = Date.now();
    let folder = "";
    while (!stop && Date.now() - started < 690000 && !(await stat(done).catch(() => undefined))) {
      if (!folder || !(await stat(folder).catch(() => undefined))) {
        let path = "";
        try {
          path = execFileSync("xcrun", ["simctl", "get_app_container", device, "app.doompile", "data"],
            { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 }).trim();
        } catch { await wait(1000); continue; }
        const data = await realpath(path);
        if (!uuidPattern.test(basename(data).toLowerCase()) ||
          !dirname(data).endsWith("/CoreSimulator/Devices/" + device + "/data/Containers/Data/Application"))
          throw new Error("Unexpected preview container");
        folder = join(data, "Library", "Application Support", "DoompileRecordings");
        if (!(await stat(folder).catch(() => undefined))) { await wait(1500); continue; }
      }
      if (await realpath(folder) !== folder) throw new Error("Unexpected recording path");
      stage = completed.size ? "second recording" : "first recording";
      for (const name of await readdir(folder)) {
        const id = basename(name, ".json");
        if (!uuidPattern.test(id) || name !== id + ".json") continue;
        const path = join(folder, name);
        const info = await lstat(path);
        if (!info.isFile() || info.size > 65536) continue;
        const journal = JSON.parse(await readFile(path, "utf8"));
        if (journal.id !== id || journal.userId !== server.owner || journal.source !== "phone" ||
          journal.status !== "ready" || journal.imported !== true || journal.uploaded ||
          journal.playable !== true || journal.mimeType !== "audio/mp4" || journal.durationMs <= 0 ||
          !["voice", "meeting"].includes(journal.kind) || completed.has(journal.kind)) continue;
        const recording = join(folder, id + ".m4a");
        const file = await lstat(recording);
        if (!file.isFile() || file.size !== journal.bytes || file.size > 32 * 1024 * 1024)
          throw new Error("Invalid file length");
        stage = "transport and readback";
        const result = await server.exercise({ id, kind: journal.kind, bytes: await readFile(recording) }, command);
        console.log("Preview audio " + JSON.stringify(result));
        completed.add(journal.kind);
        if (completed.size === 2) return;
      }
      await wait(750);
    }
    throw new Error("Missing finalized files");
  } finally { server.close(); }
}

probe().catch(() => {
  console.error("Could not verify disposable recordings at stage " + stage + ".");
  process.exitCode = 1;
});
