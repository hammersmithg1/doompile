/** A published version is distinct from a cache checkpoint acknowledged by sync. */
export type ShareKind = "note" | "file";
export interface Publication {
  slug: string;
  versionId: string | null;
  publishedAt: string;
  token: string;
  ahead: number;
}
export interface PublicProfile {
  login: string;
  origin: string;
}
export interface ShareStatus extends PublicProfile {
  publication: Publication | null;
  suggested: string;
  currentVersionId: string | null;
  revision: number | null;
}

export const loginPattern = /^[a-z0-9][a-z0-9_-]{1,30}[a-z0-9]$/;
const reserved = new Set([
  "api",
  "notes",
  "admin",
  "connect",
  "mcp",
  "downloads",
  "doompile",
  "brand",
  "support",
  "login",
  "settings",
  "static",
  "help",
  "www",
  "auth",
]);
export function validLogin(login: string) {
  return loginPattern.test(login) && !reserved.has(login);
}

export const slugPattern = /^[\p{L}\p{N}_-][\p{L}\p{N}\p{M}_.-]{0,99}$/u;
export function defaultSlug(title: string, fallback: string) {
  const clean = title
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_.-]+/gu, "-")
    .replace(/^[.\p{M}-]+/u, "");
  return (
    Array.from(clean)
      .slice(0, 100)
      .join("")
      .replace(/[.-]+$/, "") || fallback
  );
}

export function linkAddress(profile: PublicProfile, slug: string) {
  return profile.origin + "/" + profile.login + "/" + slug;
}

export function newerVersions(count: number) {
  const plural =
    count % 100 >= 11 && count % 100 <= 14
      ? "версий"
      : count % 10 === 1
        ? "версию"
        : count % 10 >= 2 && count % 10 <= 4
          ? "версии"
          : "версий";
  return "Черновик на " + count + " " + plural + " впереди";
}

export interface DriveItem {
  id: string;
  name: string;
  parentId: string | null;
  kind: "file" | "folder";
  size: number | null;
  updatedAt: string;
  trashedAt: string | null;
  shared: boolean;
}
export type DriveChange =
  | { action: "folder"; name: string; parentId: string | null }
  | { action: "rename"; id: string; name: string }
  | { action: "move"; ids: string[]; parentId: string | null }
  | { action: "trash" | "restore"; ids: string[] };

export const maxFileBytes = 512 * 1024 * 1024;
export function formatFileSize(bytes: number) {
  if (bytes < 1024) return bytes + " Б";
  const value = bytes < 1024 * 1024 ? bytes / 1024 : bytes / (1024 * 1024);
  return (
    value.toLocaleString("ru", { maximumFractionDigits: 1 }) +
    (bytes < 1024 * 1024 ? " КБ" : " МБ")
  );
}
