import { fileMime } from "../../editor/src/attachments";
import { assets, type Asset, type DeliveryContext } from "./delivery";
import type { Note } from "./model";
import { deviceOffline, fetchWithTimeout } from "./network";
import type { RecordingEnvironment } from "./recording-types";
import { uploadIssue, type UploadIssue } from "./uploads";

type Check = "checking" | "confirmed" | "absent" | UploadIssue;
type Entry = { asset: Asset; state: Check };
const key = (asset: Asset) => asset.kind + ":" + asset.id;

/** A note can arrive before its media. Check the server's receipt for visible
 * attachments with no local PUT receipt. One cache per authenticated workspace,
 * no download or playback and no occupation of the recorder's upload queue. */
export class MediaChecks {
  private entries = new Map<string, Entry>();
  private listeners = new Set<() => void>();
  private version = 0;
  private waiting: Entry[] = [];
  private work?: Promise<void>;
  constructor(private env?: RecordingEnvironment) {}
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  snapshot = () => this.version;
  private emit() {
    this.version++;
    this.listeners.forEach(fn => fn());
  }
  get(asset: Asset) {
    return this.entries.get(key(asset))?.state;
  }
  unresolved() {
    return Array.from(this.entries.values()).filter(entry => entry.state !== "confirmed");
  }
  // Only HEAD lookups belong to this cache. Removed notes (including Trash)
  // must never discard durable originals, pending PUTs or their receipts.
  retain(notes: Note[], queue: Pick<DeliveryContext, "audio" | "photo">) {
    if (!this.entries.size) return;
    const inactive = new Set(this.entries.keys());
    for (const note of notes) {
      for (const asset of assets(note.content)) {
        const uploads = queue[asset.kind];
        if (!uploads.items.has(asset.id) && !uploads.confirmed.has(asset.id)) inactive.delete(key(asset));
      }
      if (!inactive.size) return;
    }
    for (const id of inactive) this.entries.delete(id);
    this.waiting = this.waiting.filter(entry => !inactive.has(key(entry.asset)));
    this.emit();
  }
  check(files: Asset[], queue: Pick<DeliveryContext, "audio" | "photo">) {
    if (!this.env || this.env.offline) return Promise.resolve();
    const queued = this.waiting.length;
    for (const asset of files) {
      const current = queue[asset.kind];
      if (!current.checked || current.unreadable || current.items.has(asset.id) ||
        current.confirmed.has(asset.id) || this.get(asset)) continue;
      this.enqueue(asset);
    }
    if (this.waiting.length > queued) this.emit();
    return this.drain();
  }
  retry() {
    if (deviceOffline()) return Promise.resolve();
    for (const { asset, state } of this.unresolved())
      if (state !== "checking") this.enqueue(asset);
    if (this.waiting.length) this.emit();
    return this.drain();
  }
  private enqueue(asset: Asset) {
    const entry: Entry = { asset, state: "checking" };
    this.entries.set(key(asset), entry);
    this.waiting.push(entry);
  }
  private drain() {
    if (this.work) return this.work;
    if (!this.waiting.length) return Promise.resolve();
    return this.work = this.runChecks();
  }
  private async runChecks() {
    try {
      while (this.waiting.length) {
        const batch = this.waiting.splice(0, 3);
        await Promise.all(batch.map(async entry => {
          const state = await this.head(entry.asset);
          // A restore can start a different lookup for the same ID while a
          // pre-deletion HEAD is still in flight.
          if (this.entries.get(key(entry.asset)) === entry) entry.state = state;
        }));
        this.emit();
      }
    } finally {
      // Release the worker in the same turn as the empty-queue check. A
      // restore scheduled by the last notification must start its own HEAD.
      this.work = undefined;
    }
  }
  private async head(asset: Asset): Promise<Check> {
    if (deviceOffline()) return "connection";
    const { apiOrigin, token, userId } = this.env!;
    try {
      const response = await fetchWithTimeout(apiOrigin + "/api/v2/media/" + asset.id, {
        method: "HEAD",
        headers: {
          "X-Doompile-User-ID": userId,
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        cache: "no-store",
        credentials: token ? "omit" : "same-origin",
      });
      if (response.status === 404) return "absent";
      if (!response.ok) return uploadIssue(response.status);
      const type = response.headers.get("content-type") ?? "";
      const length = response.headers.get("content-length");
      // Some HTTP intermediaries omit Content-Length on HEAD. The media
      // endpoint also returns a strong, content-addressed ETag on success.
      const complete = length === null
        ? /^"[a-f0-9]{64}"$/.test(response.headers.get("etag") ?? "")
        : Number.isSafeInteger(Number(length)) && Number(length) > 0;
      return response.status === 200 && !response.redirected && complete &&
        (asset.file ? type === fileMime : type.startsWith(asset.kind === "audio" ? "audio/" : "image/")) ? "confirmed" : "receipt";
    } catch {
      return "connection";
    }
  }
}
