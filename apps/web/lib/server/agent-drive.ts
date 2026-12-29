import type { AgentProfile } from "../../../../packages/app/src/agents";
import type { DriveItem } from "../../../../packages/app/src/sharing";
import { denied, type ToolPlan } from "./agent-notebook";
import { fileContext } from "./agent-references";
import { stale } from "./agent-text";
import type { Invocation } from "./agent-tools";
import { files } from "./files";
import { hash } from "./identity";
import type { Notes } from "./notes";

export function ownerDrive(store: Notes, owner?: string) {
  if (!owner) throw denied();
  const drive = files(owner);
  if (drive.db !== store.db) throw denied();
  return drive;
}
const live = (drive: ReturnType<typeof files>) => drive.list().filter((f) => !f.trashedAt);
function folder(items: DriveItem[], id?: string) {
  if (!id) return "Файлы";
  const entry = items.find((f) => f.id === id && f.kind === "folder");
  if (!entry) throw stale();
  return entry.name;
}
export function drivePage(items: DriveItem[], offset = 0) {
  return {
    items: items.slice(offset, offset + 30),
    nextOffset: items.length > offset + 30 ? offset + 30 : undefined,
  };
}
function folderSnapshot(items: DriveItem[], item: DriveItem, parentId?: string) {
  const subtree = new Set([item.id]);
  const children = new Map<string, string[]>();
  const byId = new Map(items.map((row) => [row.id, row]));
  for (const row of items)
    if (row.parentId) {
      const group = children.get(row.parentId) ?? [];
      group.push(row.id);
      children.set(row.parentId, group);
    }
  for (const id of subtree) for (const child of children.get(id) ?? []) subtree.add(child);
  const related = new Set(subtree);
  if (parentId) related.add(parentId);
  for (const key of related) {
    const parent = byId.get(key)?.parentId;
    if (parent) related.add(parent);
  }
  return {
    count: subtree.size - 1,
    stamp: hash(JSON.stringify([...related].sort().map((id) => byId.get(id)))),
  };
}
type FileCall = Extract<Invocation, { name: "list_files" | "read_file" | "create_folder" | "organize_file" }>;
export function planDrive(
  store: Notes,
  owner: string | undefined,
  p: AgentProfile,
  call: FileCall,
): ToolPlan {
  const grant = p.workspace?.files;
  if (p.channel !== "agent" || !grant) throw denied();
  const drive = ownerDrive(store, owner);
  if (call.name === "create_folder") {
    const { parentId, name } = call.args;
    if (!grant.create || (parentId && !grant.read)) throw denied();
    const parent = parentId ? folder(live(drive), parentId) : "Файлы";
    return {
      mode: "allow",
      text: "Создание папки",
      detail: parent + " / " + name,
      run: () => {
        const created = drive.change({ action: "folder", name, parentId: parentId ?? null });
        return { data: grant.read ? created : { created: true } };
      },
    };
  }
  if (!grant.read) throw denied();
  const items = live(drive);
  if (call.name === "list_files") {
    const { parentId, query, offset } = call.args;
    const label = folder(items, parentId);
    const q = query?.toLowerCase();
    const entries = items.filter(
      (f) =>
        ((q && !parentId) || f.parentId === (parentId ?? null)) && (!q || f.name.toLowerCase().includes(q)),
    );
    return {
      mode: "allow",
      text: query ? "Поиск файлов" : "Содержимое папки",
      detail: query || label,
      run: () => ({ data: drivePage(entries, offset) }),
    };
  }
  const item = items.find((f) => f.id === call.args.id);
  if (!item) throw stale();
  if (call.name === "read_file") {
    if (item.kind !== "file") throw denied();
    return {
      mode: "allow",
      text: "Чтение файла",
      detail: item.name,
      snapshot: JSON.stringify(item),
      run: () => ({ data: item }),
    };
  }
  const { id, action, updatedAt, name, parentId } = call.args;
  if (!grant.edit || (action === "rename") !== !!name || (parentId && action !== "move")) throw denied();
  if (updatedAt !== item.updatedAt) throw stale();
  const { stamp, count } = folderSnapshot(items, item, parentId);
  const target = action === "move" ? folder(items, parentId) : name;
  return {
    mode: "ask",
    text:
      { move: "Переместить", rename: "Переименовать", trash: "В корзину" }[action] +
      (item.kind === "folder" ? " папку" : " файл"),
    detail: [
      item.name + (target ? " → " + target : ""),
      count ? "Внутри · " + count : undefined,
      action === "trash" ? "Публичные ссылки перестанут работать." : undefined,
    ]
      .filter(Boolean)
      .join("\n"),
    snapshot: stamp,
    run: () => {
      drive.change(
        action === "rename"
          ? { action, id, name }
          : action === "move"
            ? { action, ids: [id], parentId: parentId ?? null }
            : { action, ids: [id] },
      );
      return { data: { saved: true } };
    },
  };
}

// Don't hold SQLite locks while reading an object. Check the exact file and
// current grant on either side of the await before returning any bytes.
export async function readDriveFile(
  store: Notes,
  owner: string,
  profile: () => AgentProfile,
  call: Extract<FileCall, { name: "read_file" }>,
) {
  const plan = planDrive(store, owner, profile(), call);
  const file = plan.run().data as DriveItem;
  const data = await fileContext(
    owner,
    { kind: "file", id: file.id, label: file.name },
    16000,
    call.args.offset,
  );
  if (plan.snapshot !== planDrive(store, owner, profile(), call).snapshot) throw stale();
  return data;
}
