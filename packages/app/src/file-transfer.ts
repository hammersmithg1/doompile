import { NativeModules, Platform } from "react-native";
import { type CloudClient, errorLabel } from "./cloud-client";
import { uuid } from "./model";
import type { DriveItem } from "./sharing";

type Batch = Array<{ file: File; path: string[] }>;

export function chooseFiles(start: (files: Batch) => void) {
  const picker = document.createElement("input");
  picker.type = "file";
  picker.multiple = true;
  picker.onchange = () => {
    if (picker.files?.length)
      start(Array.from(picker.files, (file) => ({ file, path: [] })));
  };
  picker.click();
}

// Chromium exposes dropped directories as paged batches of entries. Resolve
// the handles during the drop event before the browser closes its data store.
export async function collectDrop(data: DataTransfer): Promise<Batch> {
  const files = Array.from(data.files);
  const roots = Array.from(data.items ?? [], (item) =>
    item.webkitGetAsEntry?.(),
  );
  if (!roots.length || roots.some((root) => !root))
    return files.map((file) => ({ file, path: [] }));
  const batch: Batch = [];
  async function visit(entry: FileSystemEntry, path: string[]) {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      );
      batch.push({ file, path });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const children = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject),
      );
      if (!children.length) return;
      for (const child of children) await visit(child, [...path, entry.name]);
    }
  }
  for (const entry of roots) if (entry) await visit(entry, []);
  return batch;
}

export async function sendBatch(
  client: CloudClient,
  parentId: string | null,
  batch: Batch,
  progress: (message: string) => void,
) {
  const folders = new Map<string, string>();
  let failed = 0,
    message = "";
  for (const [index, { file, path }] of batch.entries()) {
    progress(`${index + 1} из ${batch.length} · ${file.name}`);
    try {
      let parent = parentId;
      let key = "";
      for (const name of path) {
        key += "/" + name;
        if (!folders.has(key)) {
          const folder = await client.change({
            action: "folder",
            name,
            parentId: parent,
          });
          folders.set(key, folder!.id);
        }
        parent = folders.get(key)!;
      }
      const id = uuid();
      try {
        await client.upload(file, parent, id);
      } catch (e) {
        // A lost response must not duplicate a successfully committed object.
        if (!(e instanceof TypeError) || !navigator.onLine) throw e;
        await client.upload(file, parent, id);
      }
    } catch (e) {
      failed++;
      message = errorLabel(e);
    }
  }
  return !batch.length
    ? "В папке нет доступных файлов."
    : failed
      ? `Не загружено ${failed} из ${batch.length}. ${message}`
      : "";
}

export async function downloadFile(client: CloudClient, item: DriveItem) {
  if (Platform.OS === "web") {
    const anchor = document.createElement("a");
    anchor.href =
      "/api/v2/files/" +
      item.id +
      "?account=" +
      encodeURIComponent(client.session.userId);
    anchor.download = item.name;
    anchor.click();
    return;
  }
  await NativeModules.DPFiles.download({
    ...client.session,
    id: item.id,
    name: item.name,
  });
}

export async function importFiles(client: CloudClient, folder: string | null) {
  const result: { failed: number; oversized: number } =
    await NativeModules.DPFiles.pickAndUpload({ ...client.session, folder });
  return result.failed
    ? `Не загружено файлов — ${result.failed}. ${result.oversized ? "Размер одного файла не должен превышать 512 МБ." : "Проверь подключение и повтори попытку."}`
    : "";
}
