import { z } from "zod";
import {
  isTextAttachment,
  maxReferences,
  rights,
  type AgentProfile,
  type AgentReference,
} from "../../../../packages/app/src/agents";
import { scopeTree } from "./agent-access";
import { denied } from "./agent-notebook";
import { projectNote } from "./agent-text";
import { uuidSchema } from "./agent-tools";
import { files } from "./files";
import { RequestError } from "./http";
import type { Notes } from "./notes";

export const references = z
  .array(
    z.strictObject({
      kind: z.enum(["note", "person", "file"]),
      id: uuidSchema,
      revision: z.number().int().positive().optional(),
    }),
  )
  .max(maxReferences)
  .refine((items) => new Set(items.map((item) => item.id)).size === items.length);

// A mention is an owner action in the private chat API. It grants no browsing,
// no edit rights and no future tool. Only stable ids cross the wire.
export function describeReferences(
  store: Notes,
  owner: string | undefined,
  profile: AgentProfile,
  items: z.infer<typeof references>,
): AgentReference[] {
  if (profile.channel !== "agent") throw denied();
  const tree = scopeTree(store.db, profile.id);
  return items.map(({ kind, id, revision }) => {
    if (kind === "file") {
      if (!owner || revision) throw denied();
      const { name } = files(owner).file(id);
      return { id, kind, label: name, mode: isTextAttachment(name) ? "text" : "metadata" };
    }
    const note = store.get(id);
    if (!tree.has(id) || !note || (note.content.attrs?.person === true) !== (kind === "person"))
      throw denied();
    if (!revision || revision !== note.revision)
      throw new RequestError("Заметка изменилась. Дождись синхронизации, затем прикрепи её снова.", 409);
    // Without notebook rules, the only thing shared is the attached text.
    // Once scoped, exclusions and the owner's confirmation mode take priority.
    const read = profile.rules.length ? rights(profile, tree, id).read : "allow";
    if (read === "deny")
      throw new RequestError("Для этой заметки нет доступа. Открепи её или выбери другой набор прав.", 403);
    return {
      kind,
      id,
      label: note.title.slice(0, 200) || "Без названия",
      revision,
      mode: read === "ask" ? "ask" : "text",
    };
  });
}

async function fileContext(owner: string, ref: AgentReference, limit: number) {
  const drive = files(owner);
  const { name, asset } = drive.file(ref.id);
  if (name !== ref.label) throw denied();
  const meta = { kind: "file", name, size: asset.size, mime: asset.mimeType };
  if (ref.mode === "metadata" || !asset.size) return { ...meta, metadataOnly: true };
  const response = await drive.download(
    ref.id,
    new Request("http://localhost/", { headers: { range: "bytes=0-" + (limit - 1) } }),
  );
  if (!response.ok || !response.body) throw new RequestError("Не удалось прочитать файл.", 409);
  const reader = response.body.getReader(),
    chunks: Buffer[] = [];
  let bytes = 0;
  try {
    while (bytes < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = value.subarray(0, limit - bytes);
      bytes += take.length;
      chunks.push(Buffer.from(take));
    }
  } finally {
    await reader.cancel();
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.includes("\u0000")) return { ...meta, metadataOnly: true };
  return { ...meta, text, truncated: bytes < asset.size };
}

/** Resolve only the most recent owner message. Do not retain a second copy of
 * note bodies in events. Re-check the grants after asynchronous object reads. */
export async function resolveReferences(
  store: Notes,
  owner: string,
  profile: AgentProfile,
  items: AgentReference[],
  origin: string,
) {
  if (!items.length) return [];
  const limit = Math.min(16000, Math.floor(48000 / items.length));
  const content = new Map<string, unknown>();
  for (const item of items)
    if (item.kind === "file") content.set(item.id, await fileContext(owner, item, limit));
  const refs = describeReferences(store, owner, profile, items);
  const tree = scopeTree(store.db, profile.id);
  return refs.map((ref) => {
    if (ref.kind === "file") return content.get(ref.id);
    if (ref.mode === "ask") return { kind: ref.kind, id: ref.id, requiresApproval: true, tool: "fetch" };
    const note = store.get(ref.id)!;
    const visible = (id: string) => !!profile.rules.length && rights(profile, tree, id).read === "allow";
    const view = projectNote(note, visible, "deny");
    return {
      kind: ref.kind,
      title: view.title,
      revision: view.revision,
      ...(visible(ref.id) ? { id: ref.id, url: origin + "/notes/" + ref.id } : {}),
      text: view.text.slice(0, limit),
      truncated: view.text.length > limit,
      properties: view.properties
        .slice(0, 16)
        .map((p) => ({ ...p, value: typeof p.value === "string" ? p.value.slice(0, 256) : p.value })),
    };
  });
}
