import { DatabaseSync } from "node:sqlite";
import { stat, readdir } from "node:fs/promises";
import { existsSync, createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import path from "node:path";
const directory = process.argv[2];
if (!directory || !path.isAbsolute(directory))
  throw new Error(
    "Usage: node infra/verify-backup.mjs /absolute/backup/directory",
  );
let notes = 0,
  attachments = 0;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function database(filename) {
  const db = new DatabaseSync(filename, { readOnly: true });
  const integrity = db.prepare("PRAGMA integrity_check").all();
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") {
    db.close();
    throw new Error("Backup SQLite integrity check failed.");
  }
  return db;
}
function history(db) {
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='note_versions'",
      )
      .get()
  )
    return;
  for (const row of db
    .prepare("SELECT hash,payload FROM note_history_blobs")
    .all()) {
    let bytes;
    try {
      bytes = gunzipSync(row.payload, { maxOutputLength: 16 * 1024 * 1024 });
    } catch {
      throw new Error("Backup note history has a damaged compressed blob.");
    }
    if (createHash("sha256").update(bytes).digest("hex") !== row.hash)
      throw new Error("Backup note history hash mismatch.");
  }
  for (const row of db.prepare("SELECT * FROM note_versions").all()) {
    for (const key of [
      "delta_hash",
      "checkpoint_hash",
      "input_hash",
      "snapshot_hash",
      "legacy_hash",
    ]) {
      if (
        row[key] &&
        !db
          .prepare("SELECT 1 FROM note_history_blobs WHERE hash=?")
          .get(row[key])
      )
        throw new Error("Backup note history references a missing blob.");
    }
    if (
      row.parent_revision !== null &&
      !db
        .prepare("SELECT 1 FROM note_versions WHERE note_id=? AND revision=?")
        .get(row.note_id, row.parent_revision)
    )
      throw new Error("Backup note history has a missing parent version.");
  }
  for (const row of db
    .prepare("SELECT note_id,state FROM note_replicas")
    .all()) {
    try {
      gunzipSync(row.state, { maxOutputLength: 16 * 1024 * 1024 });
    } catch {
      throw new Error("Backup current note state is damaged.");
    }
    const latest = db
      .prepare(
        "SELECT MAX(revision) AS revision FROM note_versions WHERE note_id=?",
      )
      .get(row.note_id);
    const note = db
      .prepare("SELECT payload FROM notes WHERE id=?")
      .get(row.note_id);
    if (!note || JSON.parse(note.payload).revision !== latest.revision)
      throw new Error("Backup note and history revisions differ.");
  }
}
const canonical = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
const versionKey = (note) =>
  canonical({
    id: note.id,
    title: note.title,
    content: note.content,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    deletedAt: note.deletedAt,
  });
function notebookHistory(db) {
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='note_versions'",
      )
      .get()
  )
    return;
  for (const row of db
    .prepare(
      "SELECT id,note_id,fingerprint,payload,recorded_at,kind FROM note_versions",
    )
    .iterate()) {
    const note = JSON.parse(row.payload);
    if (
      !uuid.test(row.id) ||
      note.id !== row.note_id ||
      !uuid.test(note.id) ||
      typeof note.title !== "string" ||
      note.content?.type !== "doc" ||
      !Number.isSafeInteger(note.revision) ||
      note.revision < 0 ||
      !["edit", "merge"].includes(row.kind) ||
      !Number.isFinite(Date.parse(row.recorded_at)) ||
      !db.prepare("SELECT 1 FROM notes WHERE id=?").get(row.note_id)
    )
      throw new Error("Backup contains an invalid notebook history entry.");
    if (
      createHash("sha256").update(versionKey(note)).digest("hex") !==
      row.fingerprint
    )
      throw new Error("Backup notebook history hash mismatch.");
  }
  for (const row of db
    .prepare("SELECT note_id,revision,payload FROM note_revisions")
    .iterate()) {
    const note = JSON.parse(row.payload);
    if (
      note.id !== row.note_id ||
      note.revision !== row.revision ||
      !Number.isSafeInteger(row.revision) ||
      row.revision < 1 ||
      note.content?.type !== "doc" ||
      !db.prepare("SELECT 1 FROM notes WHERE id=?").get(row.note_id)
    )
      throw new Error("Backup contains an invalid notebook merge base.");
  }
  for (const row of db.prepare("SELECT id,payload FROM notes").iterate()) {
    const note = JSON.parse(row.payload);
    const revision = db
      .prepare(
        "SELECT payload FROM note_revisions WHERE note_id=? AND revision=?",
      )
      .get(row.id, note.revision);
    if (
      !revision ||
      versionKey(JSON.parse(revision.payload)) !== versionKey(note)
    )
      throw new Error("Backup notebook and current history revision differ.");
  }
  for (const row of db
    .prepare("SELECT note_id,fingerprint,base_revision FROM note_mutations")
    .iterate())
    if (
      !Number.isSafeInteger(row.base_revision) ||
      row.base_revision < 0 ||
      !db
        .prepare(
          "SELECT 1 FROM note_versions WHERE note_id=? AND fingerprint=?",
        )
        .get(row.note_id, row.fingerprint)
    )
      throw new Error("Backup notebook has a missing submitted version.");
}
async function file(filename, size) {
  const entry = await stat(filename);
  if (!entry.isFile() || entry.size !== size)
    throw new Error("Backup attachment is missing or incomplete.");
  attachments++;
}
async function mediaAssets(db, owner) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='audio_assets'").get()) return;
  for (const row of db.prepare("SELECT id,payload FROM audio_assets").iterate()) {
    const asset = JSON.parse(row.payload);
    if (!uuid.test(row.id) || asset.id !== row.id || !/^[a-f0-9]{64}$/.test(asset.sha256) ||
        !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 512 * 1024 * 1024 ||
        (asset.mimeType?.startsWith("image/") && asset.size > 4 * 1024 * 1024) ||
        (asset.mimeType === "application/octet-stream" && asset.size > 16 * 1024 * 1024) ||
        !["application/octet-stream", "image/jpeg", "image/png", "audio/mp4", "audio/aac", "audio/webm", "audio/ogg", "audio/wav", "audio/mpeg"].includes(asset.mimeType) ||
        !["filesystem", "s3"].includes(asset.storage) || !Number.isFinite(Date.parse(asset.createdAt)))
      throw new Error("Backup contains invalid media metadata.");
    let filename;
    if (asset.storage === "filesystem") filename = path.join(directory, "users", owner, "media", asset.sha256);
    else {
      if (typeof asset.bucket !== "string" || !/^[a-z][a-z0-9-]{0,24}-[a-f0-9-]{36}$/.test(asset.bucket) || !asset.bucket.endsWith("-" + owner))
        throw new Error("Backup audio bucket belongs to a different account.");
      filename = path.join(directory, "s3", asset.bucket, asset.sha256);
    }
    await file(filename, asset.size);
    // The common S3 pass below hashes every object once, including audio.
    if (asset.storage === "filesystem") {
      const digest = createHash("sha256");
      for await (const chunk of createReadStream(filename)) digest.update(chunk);
      if (digest.digest("hex") !== asset.sha256) throw new Error("Backup audio checksum mismatch.");
    }
  }
}
async function legacy(filename, files) {
  const db = database(filename);
  try {
    history(db);
    for (const { payload } of db.prepare("SELECT payload FROM notes").all()) {
      notes++;
      for (const attachment of JSON.parse(payload).attachments || []) {
        const id = /^\/api\/attachments\/([a-f0-9-]{36})$/i.exec(
          attachment.url,
        )?.[1];
        if (id) await file(path.join(files, id), attachment.size);
      }
    }
  } finally {
    db.close();
  }
}
const identityFile = path.join(directory, "identity.sqlite");
if (existsSync(identityFile)) {
  const identity = database(identityFile);
  const users = new Set(
    identity
      .prepare("SELECT id FROM users")
      .all()
      .map((row) => row.id),
  );
  identity.close();
  const folders = await readdir(path.join(directory, "users")).catch(
    (error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  for (const id of folders) {
    if (!uuid.test(id) || !users.has(id))
      throw new Error("Backup collection has no registered owner.");
    const mvpFile = path.join(directory, "users", id, "notes.sqlite");
    if (existsSync(mvpFile)) {
      const mvp = database(mvpFile);
      try {
        notebookHistory(mvp);
        await mediaAssets(mvp, id);
        for (const row of mvp.prepare("SELECT id,payload FROM notes").all()) {
          const note = JSON.parse(row.payload);
          if (
            note.id !== row.id ||
            !uuid.test(note.id) ||
            typeof note.title !== "string" ||
            note.content?.type !== "doc" ||
            !Number.isSafeInteger(note.revision) ||
            note.revision < 1
          )
            throw new Error("Backup contains an invalid note.");
          notes++;
        }
      } finally {
        mvp.close();
      }
    }
    const legacyFile = path.join(directory, "users", id, "doompile.sqlite");
    if (!existsSync(legacyFile)) continue;
    const db = database(legacyFile);
    try {
      history(db);
      for (const { payload } of db.prepare("SELECT payload FROM notes").all()) {
        notes++;
        for (const attachment of JSON.parse(payload).attachments || []) {
          const ref = /^\/api\/attachments\/([a-f0-9-]{36})$/i.exec(
            attachment.url,
          )?.[1];
          if (
            ref &&
            !db.prepare("SELECT id FROM attachments WHERE id=?").get(ref)
          )
            throw new Error(
              "Backup note references missing attachment metadata.",
            );
        }
      }
      for (const row of db
        .prepare(
          "SELECT attachments.payload,attachment_objects.storage_key FROM attachments LEFT JOIN attachment_objects USING(id)",
        )
        .all()) {
        if (!/^[a-f0-9]{64}$/.test(row.storage_key || ""))
          throw new Error("Backup attachment has no S3 object key.");
        const metadata = JSON.parse(row.payload);
        const buckets = await readdir(path.join(directory, "s3"));
        const bucket = buckets.find((name) => name.endsWith("-" + id));
        if (!bucket || !/^[a-z][a-z0-9-]{0,24}-[a-f0-9-]{36}$/.test(bucket))
          throw new Error("Backup user bucket is missing.");
        await file(
          path.join(directory, "s3", bucket, row.storage_key),
          metadata.size,
        );
      }
    } finally {
      db.close();
    }
  }
  // Verify content-addressed bytes as well as metadata and database integrity.
  const buckets = await readdir(path.join(directory, "s3")).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const bucket of buckets) {
    if (
      !/^[a-z][a-z0-9-]{0,24}-[a-f0-9-]{36}$/.test(bucket) ||
      !users.has(bucket.slice(-36))
    )
      throw new Error("Unexpected backup bucket.");
    for (const key of await readdir(path.join(directory, "s3", bucket))) {
      if (!/^[a-f0-9]{64}$/.test(key))
        throw new Error("Invalid backup object key.");
      const digest = createHash("sha256");
      for await (const chunk of createReadStream(
        path.join(directory, "s3", bucket, key),
      ))
        digest.update(chunk);
      if (digest.digest("hex") !== key)
        throw new Error("Backup object checksum mismatch.");
    }
  }
  if (existsSync(path.join(directory, "legacy.sqlite")))
    await legacy(
      path.join(directory, "legacy.sqlite"),
      path.join(directory, "legacy-attachments"),
    );
} else {
  await legacy(
    path.join(directory, "doompile.sqlite"),
    path.join(directory, "attachments"),
  );
}
if (existsSync(path.join(directory, "telemetry.sqlite")))
  database(path.join(directory, "telemetry.sqlite")).close();
console.log(
  `Backup verified: ${notes} notes; ${attachments} stored/referenced files.`,
);
