import type { JSONContent } from "@tiptap/core";
import { byteLength, toByteArray } from "base64-js";
import { uuidPattern } from "./daily";
import { uuid, type Storage } from "./model";
import type { RecordingEnvironment } from "./recording-types";
import { deviceOffline, fetchWithTimeout } from "./network";
import { changeUpload, emptyUploads, interruptedUpload, isUploadIssue, uploadIssue, uploadList, verifyUpload, type Uploads } from "./uploads";

const maxBytes = 4 * 1024 * 1024;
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

function readImage(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Не удалось прочитать файл."));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}

// Re-encode user-selected images before storage. Do not copy GPS/EXIF or external URLs.
export async function browserPhoto(file: File): Promise<string> {
  if (!/^image\/(jpeg|png|webp|gif|heic|heif)$/i.test(file.type) || file.size > 40 * 1024 * 1024)
    throw new Error("Выбери фотографию до 40 МБ.");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Не удалось подготовить фотографию.");
    if (file.type === "image/png") {
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const png = canvas.toDataURL("image/png");
      if (png.length < 2100000) return png;
    }
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL("image/jpeg", 0.87);
    if (data.length < 5000000) return data;
    const compact = canvas.toDataURL("image/jpeg", 0.68);
    photoMime(compact);
    return compact;
  } finally {
    URL.revokeObjectURL(url);
  }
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
    if (data) headers["Content-Type"] = photoMime(data);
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
  async get(id: string): Promise<string> {
    if (!uuidPattern.test(id)) throw new Error("Некорректный адрес фотографии.");
    const pending = this.requests.get(id);
    if (pending) return pending;
    const work = (async () => {
      const local = await this.storage.getItem(this.prefix + id);
      if (local) {
        photoMime(local);
        return local;
      }
      if (this.env.offline) throw new Error("Нет фото на устройстве.");
      const result = await this.request(id, "GET");
      if (
        !result.ok ||
        !["image/jpeg", "image/png"].includes(result.headers.get("content-type") || "") ||
        Number(result.headers.get("content-length")) > maxBytes
      )
        throw new Error("Фотография пока недоступна.");
      const data = await readImage(await result.blob());
      photoMime(data);
      await this.storage.setItem(this.prefix + id, data).catch(() => {});
      return data;
    })().finally(() => this.requests.delete(id));
    this.requests.set(id, work);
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
          verifyUpload(await response.json(), id, photoMime(data), byteLength(data.slice(data.indexOf(",") + 1)));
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
