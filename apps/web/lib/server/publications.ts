import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { versionKey } from "../../../../packages/app/src/merge";
import {
  defaultSlug,
  loginPattern,
  slugPattern,
  type Publication,
  type ShareKind,
  type ShareStatus,
} from "../../../../packages/app/src/sharing";
import { files } from "./files";
import { RequestError } from "./http";
import { identities } from "./identity";
import { media } from "./media";
import { notes, noteID, parseNote, type Note } from "./notes";

type Row = Omit<Publication, "ahead"> & {
  kind: ShareKind;
  target: string;
  filename: string | null;
};
const select =
  "SELECT kind,target,slug,version AS versionId,published_at AS publishedAt,token,filename FROM publications";
const hidden = () => new RequestError("Публикация недоступна.", 404);

export function attachments(document: JSONContent) {
  // Only visible nodes in this snapshot grant access. In particular the
  // separate discussion, including its uploaded files, lives in doc.attrs.
  const result = new Map<
    string,
    { type: "image" | "audio" | "file"; name?: string }
  >();
  const visit = (node: JSONContent) => {
    if (node.type === "photo")
      result.set(node.attrs!.photoId, { type: "image" });
    if (node.type === "attachment")
      result.set(node.attrs!.fileId, { type: "file", name: node.attrs!.name });
    if (
      (node.type === "audio" || node.type === "meeting") &&
      node.attrs?.audioId
    )
      result.set(node.attrs.audioId, { type: "audio" });
    node.content?.forEach(visit);
  };
  visit(document);
  return result;
}

function visible(note: Note | null): note is Note {
  return !!note && !note.deletedAt && !note.content.attrs?.trashedAt;
}

function freeSlug(user: string, title: string, kind: ShareKind) {
  const base = defaultSlug(title, kind === "file" ? "файл" : "заметка");
  const taken = files(user).db.prepare(
    "SELECT 1 FROM publications WHERE slug=?",
  );
  let slug = base;
  for (let index = 2; taken.get(slug); index++) {
    const suffix = "-" + index;
    slug =
      Array.from(base)
        .slice(0, 100 - suffix.length)
        .join("") + suffix;
  }
  return slug;
}

export function publicationStatus(
  user: string,
  kind: ShareKind,
  id: string,
  origin: string,
  selectedVersion: string | null = null,
): ShareStatus {
  if (!noteID.test(id)) throw hidden();
  const store = files(user);
  const current = kind === "note" ? notes(user).currentVersion(id) : null;
  if (selectedVersion !== null && (!current || !noteID.test(selectedVersion)))
    throw hidden();
  // An older public snapshot must never inherit a private draft's title in its URL.
  const selected = selectedVersion
    ? notes(user).version(id, selectedVersion)
    : current;
  const title = selected ? selected.note.title : store.file(id).name;
  const row = store.db
    .prepare(select + " WHERE kind=? AND target=?")
    .get(kind, id) as Row | undefined;
  let publication: Publication | null = null;
  if (row) {
    const { slug, versionId, publishedAt, token } = row;
    let ahead = 0;
    if (current && versionId && current.id !== versionId) {
      // The journal also contains offline branches. Count entries only for
      // this note, up to its current head, never another note's global sequence.
      const count = store.db
        .prepare(
          `SELECT COUNT(*) AS n FROM note_versions
        WHERE note_id=? AND sequence>(SELECT sequence FROM note_versions WHERE id=?)
        AND sequence<=(SELECT sequence FROM note_versions WHERE id=?)`,
        )
        .get(id, versionId, current.id)!.n;
      ahead = Math.max(1, Number(count));
    }
    publication = { slug, versionId, publishedAt, token, ahead };
  }
  return {
    login: identities().publicLogin(user),
    origin,
    publication,
    suggested: publication?.slug ?? freeSlug(user, title, kind),
    currentVersionId: current?.id ?? null,
    revision: current?.note.revision ?? null,
  };
}

export function setPublication(
  user: string,
  kind: ShareKind,
  id: string,
  input: unknown,
  origin: string,
) {
  if (!noteID.test(id) || !input || typeof input !== "object") throw hidden();
  const {
    action,
    expected,
    slug: raw,
    versionId,
    snapshot,
    login,
  } = input as Record<string, unknown>;
  const store = files(user);
  const status = publicationStatus(user, kind, id, origin);
  const slug =
    typeof raw === "string" ? raw.trim().normalize("NFC").toLowerCase() : "";
  const conflict = () =>
    new RequestError(
      "Публикация изменилась. Открой настройки ссылки заново.",
      409,
    );
  if (status.login !== login) throw conflict();
  if (action !== "revoke" && !slugPattern.test(slug))
    throw new RequestError(
      "Введи адрес до 100 символов. Подойдут буквы, цифры, дефис, точка и подчёркивание.",
    );
  const version =
    action === "publish" &&
    kind === "note" &&
    typeof versionId === "string" &&
    noteID.test(versionId)
      ? notes(user).version(id, versionId)
      : null;
  if (action === "publish" && kind === "note") {
    if (!version || !visible(version.note))
      throw new RequestError("Выбери сохранённую версию заметки.");
    // Refuse to publish a different client's head while local edits or a
    // conflicting save are in flight. Only the stored snapshot is made public.
    if (
      !snapshot ||
      versionKey({ ...parseNote(snapshot, id), revision: 0 }) !==
        versionKey(version.note)
    )
      throw new RequestError(
        "Заметка изменилась. Дождись синхронизации и выбери версию заново.",
        409,
      );
    for (const [asset, { type }] of attachments(version.note.content))
      if (!media(user).has(asset, type))
        throw new RequestError(
          "Дождись загрузки всех вложений этой версии.",
          409,
        );
  }
  store.write(() => {
    const row = store.db
      .prepare(select + " WHERE kind=? AND target=?")
      .get(kind, id) as Row | undefined;
    if ((row?.token ?? null) !== expected) throw conflict();
    if (action === "revoke") {
      store.db
        .prepare("DELETE FROM publications WHERE kind=? AND target=?")
        .run(kind, id);
      return;
    }
    if (
      store.db
        .prepare(
          "SELECT 1 FROM publications WHERE slug=? AND NOT (kind=? AND target=?)",
        )
        .get(slug, kind, id)
    )
      throw new RequestError("Этот адрес занят. Выбери другой.", 409);
    if (action === "rename" && row) {
      store.db
        .prepare(
          "UPDATE publications SET slug=?,token=? WHERE kind=? AND target=?",
        )
        .run(slug, randomUUID(), kind, id);
      return;
    }
    if (action !== "publish")
      throw new RequestError("Выбери действие с публикацией.");
    if (kind === "note" && !visible(notes(user).get(id))) throw hidden();
    const filename = kind === "file" ? store.file(id).name : null;
    store.db
      .prepare(
        `INSERT INTO publications(kind,target,slug,version,published_at,token,filename)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(kind,target) DO UPDATE SET
      slug=excluded.slug,version=excluded.version,published_at=excluded.published_at,
      token=excluded.token,filename=excluded.filename`,
      )
      .run(
        kind,
        id,
        slug,
        version?.id ?? null,
        new Date().toISOString(),
        randomUUID(),
        filename,
      );
  });
  return publicationStatus(user, kind, id, origin);
}

export function resolvePublication(login: string, slug: string) {
  if (!loginPattern.test(login) || !slugPattern.test(slug)) throw hidden();
  const owner = identities().publicOwner(login);
  if (!owner) throw hidden();
  const store = files(owner);
  const row = store.db.prepare(select + " WHERE slug=?").get(slug) as
    Row | undefined;
  if (!row) throw hidden();
  if (row.kind === "file" && row.filename) {
    const { asset } = store.file(row.target);
    return {
      kind: "file" as const,
      owner,
      id: row.target,
      name: row.filename,
      size: asset.size,
    };
  }
  if (!row.versionId || !visible(notes(owner).get(row.target))) throw hidden();
  const { note } = notes(owner).version(row.target, row.versionId);
  if (!visible(note)) throw hidden();
  return { kind: "note" as const, owner, note };
}
