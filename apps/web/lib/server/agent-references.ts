import { z } from "zod";
import {
  isTextAttachment,
  maxReferences,
  rights,
  type AgentProfile,
  type AgentReference,
} from "../../../../packages/app/src/agents";
import { bbContext } from "./agent-bb";
import type { User } from "./identity";
import { scopeTree } from "./agent-access";
import { denied } from "./agent-notebook";
import { projectNote } from "./agent-text";
import { uuidSchema } from "./agent-tools";
import { files } from "./files";
import { RequestError } from "./http";
import type { Notes } from "./notes";

export const references = z
  .array(
    z
      .strictObject({
        kind: z.enum(["note", "person", "file", "bb"]),
        label: z.string().trim().min(1).max(120).optional(),
        id: uuidSchema,
        revision: z.number().int().positive().optional(),
      })
      .refine((r) => (r.kind === "bb" ? !!r.label && !!r.revision : r.label === undefined)),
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
  return items.map(({ kind, id, revision, label }) => {
    if (kind === "bb") {
      if (!owner || !revision || !label) throw denied();
      return { id, kind, label, revision };
    }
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
    const read = profile.rules.length || profile.workspace ? rights(profile, tree, id).read : "allow";
    if (read === "deny")
      throw new RequestError(
        "Для этой заметки нет доступа. Открепи её или разреши чтение в настройках агента.",
        403,
      );
    return {
      kind,
      id,
      label: note.title.slice(0, 200) || "Без названия",
      revision,
      mode: read === "ask" ? "ask" : "text",
    };
  });
}

export async function fileContext(owner: string, ref: AgentReference, limit: number, offset = 0) {
  const drive = files(owner);
  const { name, asset } = drive.file(ref.id);
  if (name !== ref.label) throw denied();
  const meta = { kind: "file", name, size: asset.size, mime: asset.mimeType };
  if (ref.mode === "metadata" || !isTextAttachment(name) || !asset.size || offset >= asset.size)
    return { ...meta, metadataOnly: true };
  const response = await drive.download(
    ref.id,
    new Request("http://localhost/", { headers: { range: "bytes=" + offset + "-" + (offset + limit - 1) } }),
  );
  if ((offset && response.status !== 206) || !response.ok || !response.body)
    throw new RequestError("Не удалось прочитать файл.", 409);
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
  // A range may end inside a Cyrillic character or emoji. Re-read only
  // those trailing bytes on the next page, retaining any BOM as input.
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks), {
      stream: offset + bytes < asset.size,
    });
  } catch {
    return { ...meta, metadataOnly: true };
  }
  bytes = Buffer.byteLength(text);
  if (!bytes || text.includes("\u0000")) return { ...meta, metadataOnly: true };
  return {
    ...meta,
    text,
    truncated: offset + bytes < asset.size,
    nextOffset: offset + bytes < asset.size ? offset + bytes : undefined,
  };
}

/** Resolve only the most recent owner message. Do not retain a second copy of
 * note bodies in events. Re-check the grants after asynchronous object reads. */
export async function resolveReferences(
  store: Notes,
  owner: string,
  profile: AgentProfile,
  items: AgentReference[],
  origin: string,
  host?: { user: User; runtime: string; signal?: AbortSignal },
) {
  if (!items.length) return [];
  const limit = Math.min(16000, Math.floor(48000 / items.length));
  const content = new Map<string, unknown>();
  for (const item of items) {
    if (item.kind === "file") content.set(item.id, await fileContext(owner, item, limit));
    if (item.kind === "bb") {
      if (!host || host.user.id !== owner) throw denied();
      content.set(item.id, await bbContext(store, host.user, host.runtime, item, limit, host.signal));
    }
  }
  const refs = describeReferences(store, owner, profile, items);
  const tree = scopeTree(store.db, profile.id);
  return refs.map((ref) => {
    if (ref.kind === "file" || ref.kind === "bb") return content.get(ref.id);
    if (ref.mode === "ask") return { kind: ref.kind, id: ref.id, requiresApproval: true, tool: "fetch" };
    const note = store.get(ref.id)!;
    const visible = (id: string) =>
      (!!profile.workspace || !!profile.rules.length) && rights(profile, tree, id).read === "allow";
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
