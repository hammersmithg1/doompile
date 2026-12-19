import { disconnectedDuringUpload } from "./network";

// Only allowlisted, actionable categories reach the UI. Never carry the
// request URL, response body, account identifier or driver message into it.
export type UploadIssue =
  | "access" | "large" | "format" | "conflict" | "server" | "connection"
  | "receipt" | "journal" | "missing" | "unavailable";
export type UploadState = "queued" | "sending" | UploadIssue;
export type Uploads = {
  checked: boolean;
  items: ReadonlyMap<string, UploadState>;
  confirmed: ReadonlySet<string>;
  lastConfirmed?: number;
  unreadable?: boolean;
};

export const emptyUploads: Uploads = { checked: false, items: new Map(), confirmed: new Set() };

export function uploadList(previous: Uploads, ids: Iterable<string>): Uploads {
  const items = new Map<string, UploadState>();
  for (const id of ids) items.set(id, previous.items.get(id) ?? "queued");
  return { checked: true, items, confirmed: previous.confirmed, lastConfirmed: previous.lastConfirmed };
}

export function changeUpload(previous: Uploads, id: string, state: UploadState | "confirmed"): Uploads {
  const items = new Map(previous.items);
  if (state === "confirmed") {
    items.delete(id);
    return { ...previous, items, confirmed: new Set(previous.confirmed).add(id), lastConfirmed: Date.now() };
  }
  items.set(id, state);
  return { ...previous, items };
}

export function isUploadIssue(state?: UploadState): state is UploadIssue {
  return !!state && state !== "queued" && state !== "sending";
}

export class UploadError extends Error {
  constructor(public readonly issue: UploadIssue) {
    super(issue);
  }
}

export function uploadIssue(status: number): UploadIssue {
  if (status === 401 || status === 403) return "access";
  if (status === 413) return "large";
  if (status === 415) return "format";
  if (status === 409) return "conflict";
  if (status === 400 || status === 422) return "receipt";
  return "server";
}

export function interruptedUpload(error: unknown): UploadState {
  if (error instanceof UploadError) return error.issue;
  if (disconnectedDuringUpload(error)) return "queued";
  const code = String((error as { code?: unknown } | null)?.code);
  const match = /^media_http_(\d{3})$/.exec(code);
  if (match) return uploadIssue(Number(match[1]));
  if (code === "media_offline") return "queued";
  if (code === "media_receipt" || error instanceof SyntaxError) return "receipt";
  if (code === "media_missing") return "missing";
  if (code === "media_connection" || error instanceof TypeError ||
      (error as { name?: unknown } | null)?.name === "TimeoutError") return "connection";
  return "unavailable";
}

/** PUT can return a successful HTTP status with a stale, incomplete or
 * unrelated body. A retry of the immutable asset remains safe in that case. */
export function verifyUpload(payload: unknown, id: string, type: string, size?: number) {
  const { asset } = (payload ?? {}) as { asset?: { id?: unknown; size?: unknown; mimeType?: unknown } };
  const declared = type.split(";", 1)[0].trim().toLowerCase();
  const expected = declared === "audio/x-m4a" || declared === "audio/m4a" ? "audio/mp4" :
    declared === "audio/wave" || declared === "audio/x-wav" ? "audio/wav" :
    declared === "audio/mp3" ? "audio/mpeg" : declared;
  if (asset?.id !== id || !Number.isSafeInteger(size) || !size || size < 0 ||
      asset.size !== size || asset.mimeType !== expected) throw new UploadError("receipt");
}
