import { fetchWithTimeout } from "./network";
import { uuid, type Note } from "./model";
import type { RecordingEnvironment } from "./recording-types";
import {
  maxFileBytes,
  type DriveChange,
  type DriveItem,
  type PublicProfile,
  type ShareKind,
  type ShareStatus,
} from "./sharing";

class CloudError extends Error {}
export function errorLabel(error: unknown) {
  return error instanceof CloudError
    ? error.message
    : "Нет связи с хранилищем. Проверь интернет и повтори попытку.";
}

async function result<T>(response: Response): Promise<T> {
  if (response.ok) return response.json();
  if (response.status === 401)
    throw new CloudError("Аккаунт изменился. Открой Doompile заново.");
  const body = await response.json().catch(() => null);
  if (
    typeof body?.error === "string" &&
    body.error.length <= 260 &&
    /[А-Яа-яЁё]/.test(body.error) &&
    !/[<>\u0000-\u001f]/.test(body.error)
  )
    throw new CloudError(body.error);
  throw new CloudError("Не удалось выполнить действие. Повтори попытку.");
}

export type PublishTarget =
  | { kind: "file"; id: string; name: string }
  | { kind: "note"; note: Note; versionId?: string };
export function targetId(target: PublishTarget) {
  return target.kind === "note" ? target.note.id : target.id;
}

export class CloudClient {
  constructor(readonly session: RecordingEnvironment) {}
  private get headers() {
    return {
      "X-Doompile-User-ID": this.session.userId,
      ...(this.session.token
        ? { Authorization: "Bearer " + this.session.token }
        : {}),
    };
  }
  private async request<T>(
    path: string,
    body?: unknown,
    method = body ? "POST" : "GET",
  ) {
    const response = await fetchWithTimeout(
      this.session.apiOrigin + "/api/v2/" + path,
      {
        method,
        headers: { ...this.headers, "Content-Type": "application/json" },
        credentials: this.session.token ? "omit" : "same-origin",
        cache: "no-store",
        ...(body !== undefined && { body: JSON.stringify(body) }),
      },
    );
    return result<T>(response);
  }
  profile() {
    return this.request<PublicProfile>("profile");
  }
  renameLogin(previous: string, login: string) {
    return this.request<PublicProfile>("profile", { previous, login }, "PUT");
  }
  status(kind: ShareKind, id: string, versionId?: string) {
    const query = versionId ? "?version=" + encodeURIComponent(versionId) : "";
    return this.request<ShareStatus>("publications/" + kind + "/" + id + query);
  }
  publish(
    target: PublishTarget,
    status: ShareStatus,
    slug: string,
    action: "publish" | "rename" | "revoke",
  ) {
    return this.request<ShareStatus>(
      "publications/" + target.kind + "/" + targetId(target),
      {
        action,
        slug,
        login: status.login,
        expected: status.publication?.token ?? null,
        ...(target.kind === "note" &&
          action === "publish" && {
            versionId: target.versionId ?? status.currentVersionId,
            snapshot: target.note,
          }),
      },
    );
  }
  async list() {
    return (await this.request<{ items: DriveItem[] }>("files")).items;
  }
  async change(input: DriveChange) {
    return (await this.request<{ item: DriveItem | null }>("files", input))
      .item;
  }
  async upload(file: File, parent: string | null, fileId = uuid()) {
    if (file.size > maxFileBytes) throw new CloudError("Файл больше 512 МБ.");
    const response = await fetchWithTimeout(
      this.session.apiOrigin + "/api/v2/files/" + fileId,
      {
        method: "PUT",
        body: file,
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          ...this.headers,
          "Content-Type": "application/octet-stream",
          "X-Doompile-Filename": encodeURIComponent(file.name),
          ...(parent && { "X-Doompile-Folder": parent }),
        },
      },
      30 * 60 * 1000,
    );
    return (await result<{ item: DriveItem }>(response)).item;
  }
}

export function drivePath(items: DriveItem[], leaf: string | null) {
  const folders = new Map(
    items
      .filter((item) => item.kind === "folder" && !item.trashedAt)
      .map((item) => [item.id, item]),
  );
  const path: DriveItem[] = [];
  while (leaf) {
    const folder = folders.get(leaf);
    if (!folder) break;
    folders.delete(leaf);
    path.unshift(folder);
    leaf = folder.parentId;
  }
  return path;
}
