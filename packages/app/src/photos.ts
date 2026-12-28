import type { JSONContent } from "@tiptap/core";
import { byteLength, toByteArray } from "base64-js";
import { uuidPattern } from "./daily";
import { uuid, type Storage } from "./model";
import type { RecordingEnvironment } from "./recording-types";
import { deviceOffline, fetchWithTimeout } from "./network";
import { changeUpload, emptyUploads, interruptedUpload, isUploadIssue, uploadIssue, uploadList, verifyUpload, type Uploads } from "./uploads";

import { fileMime, fileName, maxFileBytes, maxPhotoBytes as maxBytes, type Attachment, type LocalAttachment } from "../../editor/src/attachments";
import { browserPhoto, readData } from "../../editor/src/browser-files";
export { browserPhoto };
const filePrefix = "data:" + fileMime + ";base64,";
export function attachmentMime(data: string) {
  if (!data.startsWith(filePrefix)) return photoMime(data);
  const encoded = data.slice(filePrefix.length);
  if (!encoded || encoded.length > Math.ceil(maxFileBytes / 3) * 4 || encoded.length % 4 ||
      /[^A-Za-z0-9+/=]/.test(encoded) || encoded.slice(0, -2).includes("=") ||
      byteLength(encoded) > maxFileBytes) throw new Error("Выбери непустой файл до 16 МБ.");
  return fileMime;
}

export const photoMime = (data: string) => {
  const match = /^data:(image\/(?:jpeg|png));base64,/.exec(data);
  if (!match || data.length > Math.ceil(maxBytes / 3) * 4 + 30 || data.length <= match[0].length)
    throw new Error("Выбери другую фотографию.");
  const encoded = data.slice(match[0].length);
  const bytes = byteLength(encoded);
  const signature = match[1] === "image/png" ? "iVBORw0KGgo" : "/9j/";
  if (
    bytes < 12 ||
    bytes > maxBytes ||
    !encoded.startsWith(signature) ||
    /[^A-Za-z0-9+/=]/.test(encoded) ||
    encoded.slice(0, -2).includes("=")
  )
    throw new Error("Повреждённая фотография.");
  return match[1];
};
export function photoIds(content: JSONContent) {
  const ids = new Set<string>();
  const visit = (n: JSONContent) => {
    if (n.type === "photo" && typeof n.attrs?.photoId === "string" && uuidPattern.test(n.attrs.photoId))
      ids.add(n.attrs.photoId);
    n.content?.forEach(visit);
  };
  visit(content);
  return [...ids];
}

export function chooseBrowserPhoto(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif";
    input.oncancel = () => resolve(null);
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) resolve(null);
      else browserPhoto(file).then(resolve, reject);
    };
    input.click();
  });
}

function queue(raw: string | null) {
  const ids = JSON.parse(raw || "[]");
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string" && uuidPattern.test(id)))
    throw new Error("Не удалось прочитать очередь фотографий.");
  return new Set<string>(ids);
}

export class Photos {
  private prefix: string;
  private requests = new Map<string, Promise<string>>();
  private saving = Promise.resolve();
  private syncing: Promise<void> | null = null;
  private listeners = new Set<() => void>();
  private state = { pending: 0, error: false, generation: 0, uploads: emptyUploads };
  constructor(
    private storage: Storage,
    private env: RecordingEnvironment,
  ) {
    this.prefix = "doompile:media:" + env.apiOrigin + ":" + env.userId + ":";
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  snapshot = () => this.state;
  private set(uploads: Uploads, refresh = false) {
    const pending = uploads.items.size;
    const error = uploads.unreadable || [...uploads.items.values()].some(isUploadIssue);
    if (!refresh && uploads.checked === this.state.uploads.checked &&
        uploads.unreadable === this.state.uploads.unreadable &&
        uploads.confirmed === this.state.uploads.confirmed &&
        uploads.lastConfirmed === this.state.uploads.lastConfirmed && pending === this.state.pending &&
        [...uploads.items].every(([id, state]) => this.state.uploads.items.get(id) === state)) return;
    this.state = { uploads, pending, error, generation: this.state.generation + (refresh ? 1 : 0) };
    this.listeners.forEach(fn => fn());
  }
  private maintain(id: string, action: "enqueue" | "confirm") {
    const key = this.prefix + "pending";
    const update = (raw: string | null) => {
      const ids = queue(raw);
      if (action === "confirm") ids.delete(id);
      else ids.add(id);
      return JSON.stringify([...ids]);
    };
    const work = this.saving.then(async () => {
      let result: string;
      if (this.storage.updateItem) result = await this.storage.updateItem(key, update);
      else {
        result = update(await this.storage.getItem(key));
        await this.storage.setItem(key, result);
      }
      // Only publish the receipt once the journal is durable. A subscriber
      // must never see a successful photo as neither pending nor confirmed.
      const uploads = uploadList(this.state.uploads, queue(result));
      this.set(action === "confirm" ? changeUpload(uploads, id, "confirmed") : uploads);
    });
    this.saving = work.catch(() => {});
    return work;
  }
  async clearReview(ids: string[]) {
    if (!this.env.offline) return;
    for (const id of ids) if (uuidPattern.test(id)) await this.storage.setItem(this.prefix + id, "");
  }
  async store(data: string, sharedId?: string) {
    photoMime(data);
    return this.persist(data, sharedId);
  }
  async storeAttachment({ name, data }: LocalAttachment): Promise<Attachment> {
    const mime = attachmentMime(data);
    const fileId = await this.persist(data);
    const size = byteLength(data.slice(data.indexOf(",") + 1));
    const photo = mime !== fileMime;
    // A re-encoded image may no longer have its original extension.
    const normalized = photo ? name.replace(/\.[a-z0-9]+$/i, "") + (mime === "image/png" ? ".png" : ".jpg") : name;
    return { fileId, size, name: fileName(normalized), ...(photo && { photo: true }) };
  }
  private async persist(data: string, sharedId?: string) {
    const id = sharedId ?? uuid();
    if (!uuidPattern.test(id)) throw new Error("Проверь адрес фотографии.");
    const previous = sharedId ? await this.storage.getItem(this.prefix + id) : null;
    if (previous && previous !== data) throw new Error("Эта фотография уже существует.");
    if (!previous) await this.storage.setItem(this.prefix + id, data);
    if (!this.env.offline) await this.maintain(id, "enqueue");
    return id;
  }
  private request(id: string, method: "PUT" | "GET", data?: string) {
    const headers: Record<string, string> = { "X-Doompile-User-ID": this.env.userId };
    if (this.env.token) headers.Authorization = "Bearer " + this.env.token;
    if (data) headers["Content-Type"] = attachmentMime(data);
    const content = data ? toByteArray(data.slice(data.indexOf(",") + 1)) : undefined;
    return fetchWithTimeout(
      this.env.apiOrigin + "/api/v2/media/" + id,
      {
        method,
        headers,
        credentials: this.env.token ? "omit" : "same-origin",
        cache: "no-store",
        ...(content ? { body: content.buffer as ArrayBuffer } : {}),
      },
      45000,
    );
  }
  async get(id: string) {
    return this.fetchAsset(id, false);
  }
  async attachment(file: Attachment) {
    const data = await this.fetchAsset(file.fileId, !file.photo);
    if (byteLength(data.slice(data.indexOf(",") + 1)) !== file.size) throw new Error("Проверь размер файла.");
    return data;
  }
  private async fetchAsset(id: string, file: boolean): Promise<string> {
    if (!uuidPattern.test(id)) throw new Error("Некорректный адрес файла.");
    const key = (file ? "file:" : "photo:") + id;
    const validate = (data: string) => {
      if ((attachmentMime(data) === fileMime) !== file) throw new Error("Некорректный формат файла.");
    };
    const pending = this.requests.get(key);
    if (pending) return pending;
    const work = (async () => {
      const local = await this.storage.getItem(this.prefix + id);
      if (local) {
        validate(local);
        return local;
      }
      if (this.env.offline) throw new Error("Нет фото на устройстве.");
      const result = await this.request(id, "GET");
      if (
        !result.ok ||
        !(file ? [fileMime] : ["image/jpeg", "image/png"]).includes(result.headers.get("content-type") || "") ||
        Number(result.headers.get("content-length")) > (file ? maxFileBytes : maxBytes)
      )
        throw new Error("Вложение пока недоступно.");
      const data = await readData(await result.blob());
      validate(data);
      await this.storage.setItem(this.prefix + id, data).catch(() => {});
      return data;
    })().finally(() => this.requests.delete(key));
    this.requests.set(key, work);
    return work;
  }

  sync(refresh = false): Promise<void> {
    if (refresh) this.set(this.state.uploads, true);
    if (this.env.offline) return Promise.resolve();
    if (this.syncing) return this.syncing;
    const work = async () => {
      const seen = new Set<string>();
      for (;;) {
        await this.saving;
        const previous = this.state.uploads;
        const ids = queue(await this.storage.getItem(this.prefix + "pending"));
        if (previous !== this.state.uploads) continue;
        this.set(uploadList(previous, ids));
        if (deviceOffline()) return;
        const id = [...ids].find(id => !seen.has(id));
        if (!id) return;
        seen.add(id);
        const data = await this.storage.getItem(this.prefix + id);
        if (!data) {
          this.set(changeUpload(this.state.uploads, id, "missing"));
          continue;
        }
        this.set(changeUpload(this.state.uploads, id, "sending"));
        try {
          const response = await this.request(id, "PUT", data);
          if (!response.ok) {
            this.set(changeUpload(this.state.uploads, id, uploadIssue(response.status)));
            // Access errors affect the whole account. An HTTP failure on one
            // photo must not block later IDs. The seen set defers its retry.
            if (response.status === 401 || response.status === 403) return;
            continue;
          }
          verifyUpload(await response.json(), id, attachmentMime(data), byteLength(data.slice(data.indexOf(",") + 1)));
        } catch (error) {
          const issue = interruptedUpload(error);
          this.set(changeUpload(this.state.uploads, id, issue));
          if (issue === "receipt") continue;
          return;
        }
        try {
          await this.maintain(id, "confirm");
        } catch {
          this.set(changeUpload(this.state.uploads, id, "journal"));
          return;
        }
      }
    };
    this.syncing = work()
      .catch(() => this.set({ ...this.state.uploads, unreadable: true }))
      .finally(() => { this.syncing = null; });
    return this.syncing;
  }
}
