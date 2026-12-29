// Primary-only maintenance tools. Work against a pinned Git object, never the
// live tree. The output is a reviewable patch attached to the owner's ticket.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const exec = promisify(execFile);
const spec = (name, description, props, required = Object.keys(props)) => ({
  name,
  description,
  inputSchema: { type: "object", properties: props, required, additionalProperties: false },
});
const string = { type: "string" },
  line = { type: "integer", minimum: 1 };
const tools = [
  spec(
    "project_search",
    "Find literal text in the Doompile source at the base commit. Omit query to list paths. Optional path substring.",
    { query: string, path: string, line },
    [],
  ),
  spec(
    "project_read",
    "Read up to 200 lines from a tracked Doompile source file including proposed changes.",
    { path: string, line },
    ["path"],
  ),
  spec(
    "project_edit",
    "Propose an exact single replacement in a source file. Each successful edit is added to a unified diff on the repair ticket for review.",
    { path: string, before: string, after: string },
  ),
];
const roots = [
  "apps/web/app",
  "apps/web/components",
  "apps/web/lib",
  "apps/web/test",
  "apps/native",
  "packages/app",
  "packages/editor",
  "packages/design",
];
const allowed = (path) =>
  roots.some((root) => path.startsWith(root + "/")) &&
  /^(?:[a-zA-Z0-9._@()[\]-]+\/)*[a-zA-Z0-9._@()[\]-]+\.(tsx?|jsx?|mjs|css|swift|mm?|h|html)$/.test(path) &&
  !path.split("/").some((part) => part.startsWith(".") || part === "node_modules");
const invalid = () => {
  throw Error("project_request");
};
async function patch(changes) {
  if (!changes.size) return "";
  const dir = await mkdtemp(join(tmpdir(), "void-patch-"));
  try {
    let output = "";
    const a = join(dir, "original"),
      b = join(dir, "proposed");
    for (const [path, { base, text }] of changes) {
      if (base === text) continue;
      await writeFile(a, base, { mode: 0o600 });
      await writeFile(b, text, { mode: 0o600 });
      try {
        await exec("/usr/bin/diff", ["-u", "--label", "a/" + path, "--label", "b/" + path, a, b], {
          timeout: 5000,
          maxBuffer: 160000,
        });
      } catch (e) {
        if (e.code !== 1 || !e.stdout.startsWith("--- a/")) throw e;
        output += e.stdout;
      }
    }
    if (output.length > 64000) invalid();
    return output;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function maintenance(repo, job, emit, signal) {
  if (!repo || job.tools.length) invalid();
  const git = async (...args) =>
    (
      await exec("/usr/bin/git", ["-C", repo, "--no-pager", ...args], {
        env: {
          PATH: "/usr/bin:/bin",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_OPTIONAL_LOCKS: "0",
        },
        timeout: 10000,
        maxBuffer: 4 * 1024 * 1024,
        signal,
      })
    ).stdout;
  const sha = (await git("rev-parse", "--verify", "refs/heads/main^{commit}")).trim();
  if (!/^[a-f0-9]{40}$/.test(sha)) invalid();
  const paths = new Map();
  for (const entry of (await git("ls-tree", "-rlz", sha, "--", ...roots)).split("\0")) {
    const m = /^100(?:644|755) blob ([a-f0-9]{40}) +([0-9]+)\t(.+)$/.exec(entry);
    if (m && allowed(m[3]) && Number(m[2]) < 512000) paths.set(m[3], m[1]);
  }
  job.tools = tools;
  job.instructions +=
    "\nРаботай с исходниками Doompile на коммите " +
    sha +
    ". В project_edit можно подготовить правки для заявки. Они остаются предложением до проверки и выпуска. Не заявляй, что запускал тесты или обновил production.";
  const changes = new Map();
  let actions = 0,
    chain = Promise.resolve(),
    diff = "";
  async function invoke({ tool, arguments: args }) {
    if (signal.aborted || ++actions > 48 || !tools.some((t) => t.name === tool)) invalid();
    const { path = "", line = 1, query = "", before, after } = args;
    if (typeof path !== "string" || path.length > 300 || !Number.isSafeInteger(line) || line < 1) invalid();
    const start = line - 1;
    if (tool === "project_search") {
      if (typeof query !== "string" || query.length > 160 || /[\r\n\x00]/.test(query)) invalid();
      emit("Поиск по проекту · " + sha.slice(0, 8));
      let list = [...paths.keys()];
      if (query) {
        let matches;
        try {
          matches = await git("grep", "-InF", "--no-textconv", "-e", query, sha, "--", ...roots);
        } catch (error) {
          if (error.code !== 1) throw error;
          matches = "";
        }
        list = matches
          .split("\n")
          .map((row) => row.slice(sha.length + 1))
          .filter((s) => paths.has(s.split(":")[0]));
      }
      const result = list.filter((s) => s.split(":")[0].includes(path));
      return {
        sha,
        count: result.length,
        results: result.slice(start, start + 60).map((s) => s.slice(0, 380)),
      };
    }
    if (!paths.has(path)) invalid();
    const base = changes.get(path)?.base ?? (await git("cat-file", "blob", paths.get(path)));
    const text = changes.get(path)?.text ?? base;
    if (text.includes("\x00") || text.includes("\ufffd")) invalid();
    if (tool === "project_read") {
      emit("Читаю " + path);
      const lines = text.split("\n");
      return {
        sha,
        path,
        line,
        total: lines.length,
        text: lines
          .slice(start, start + 200)
          .join("\n")
          .slice(0, 20000),
      };
    }
    if (
      !before ||
      typeof before !== "string" ||
      typeof after !== "string" ||
      before.length + after.length > 40000 ||
      after.includes("\0") ||
      (!changes.has(path) && changes.size >= 12) ||
      text.indexOf(before) < 0 ||
      text.indexOf(before) !== text.lastIndexOf(before)
    )
      invalid();
    const change = { base, text: text.replace(before, () => after) };
    const next = await patch(new Map(changes).set(path, change));
    diff = next;
    changes.set(path, change);
    emit("Предлагаю правку · " + path);
    return { sha, path, proposed: true, applied: false };
  }
  return {
    call(params) {
      const response = chain
        .then(() => invoke(params))
        .then(
          (data) => ({ ok: true, data }),
          () => ({
            ok: false,
            data: "Проверь путь, объём и уникальность заменяемого фрагмента. Доступны только исходники проекта.",
          }),
        );
      chain = response;
      return response;
    },
    async result() {
      await chain;
      return diff ? { revision: sha, patch: diff } : undefined;
    },
  };
}
