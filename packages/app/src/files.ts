import { NativeModules, Platform } from "react-native";
import { toByteArray } from "base64-js";
import { chooseBrowserFiles } from "../../editor/src/browser-files";
import { fileMime, validAttachment, type Attachment, type LocalAttachment } from "../../editor/src/attachments";
import type { Photos } from "./photos";
import type { JSONContent } from "@tiptap/core";

export async function chooseFiles(): Promise<LocalAttachment[]> {
  return Platform.OS === "web" ? chooseBrowserFiles() : (await NativeModules.DPPhotos.pickFiles()) ?? [];
}

export async function keepFiles(store: Photos, files: LocalAttachment[]) {
  const result: Attachment[] = [];
  for (const file of files) result.push(await store.storeAttachment(file));
  void store.sync();
  return result;
}

export function findFile(doc: JSONContent, id: string): Attachment | undefined {
  if (doc.type === "attachment" && doc.attrs?.fileId === id && validAttachment(doc.attrs)) return doc.attrs;
  for (const child of doc.content ?? []) {
    const file = findFile(child, id);
    if (file) return file;
  }
}

export async function downloadFile(store: Photos, file: Attachment) {
  if (!validAttachment(file)) throw new Error("Проверь вложение.");
  const data = await store.attachment(file);
  const bytes = data.slice(data.indexOf(",") + 1);
  if (Platform.OS !== "web") {
    await NativeModules.DPPhotos.exportFile(file.name, bytes);
    return;
  }
  const link = document.createElement("a");
  link.download = file.name;
  link.href = URL.createObjectURL(new Blob([toByteArray(bytes).buffer as ArrayBuffer], { type: fileMime }));
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
