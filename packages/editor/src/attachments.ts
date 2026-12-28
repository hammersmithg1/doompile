// Opaque files are always downloaded. Only re-encoded local photos have a
// displayable MIME type. A note never contains a path, data URL or auth token.
export const fileMime = "application/octet-stream";
export const maxFileBytes = 16 * 1024 * 1024;
export const maxPhotoBytes = 4 * 1024 * 1024;
export const maxBatch = 8;
export type Attachment = { fileId: string; name: string; size: number; photo?: boolean };
export type AttachmentPlacement = { id: string; files: Attachment[] };
export type LocalAttachment = { data: string; name: string };

export function fileName(value: string) {
  const name = value.replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "_")
    .trim().replace(/^\.+|\.+$/g, "");
  if (!name) return "Вложение";
  // A downloaded filename also needs to fit the 255 byte limit on Apple.
  let bytes = 0;
  let index = 0;
  for (const char of name) {
    const n = char.codePointAt(0)!;
    bytes += n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4;
    if (bytes > 235) {
      const ext = /\.[a-z0-9]{1,12}$/i.exec(name)?.[0] ?? "";
      return name.slice(0, index).trimEnd() + "…" + ext;
    }
    index += char.length;
  }
  return name;
}
export function validAttachment(value: unknown): value is Attachment {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { fileId, name, size, photo } = value as Attachment;
  return typeof fileId === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(fileId) &&
    typeof name === "string" && name.length <= 255 && fileName(name) === name &&
    (photo === undefined || typeof photo === "boolean") &&
    Number.isSafeInteger(size) && size > 0 && size <= (photo ? maxPhotoBytes : maxFileBytes);
}
export function attachmentSize(bytes: number) {
  return bytes < 1024 ? bytes + " Б" : bytes < 1024 * 1024 ? Math.ceil(bytes / 1024) + " КБ"
    : (bytes / (1024 * 1024)).toFixed(1).replace(".", ",") + " МБ";
}
