import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { testEnvironment } from "./test-accounts";
import { commitEdit } from "./agent-notebook";
import { saveIdentity } from "./agent-store";
import { emptyProfile } from "../../../../packages/app/src/agents";
import { media } from "./media";
import { publicOrigin, sameOrigin } from "./auth";
import { files } from "./files";
import { notes, parseNote, type Note } from "./notes";
import {
  GET as status,
  POST as update,
} from "../../app/api/v2/publications/[kind]/[id]/route";
import { GET as view } from "../../app/[login]/[slug]/[[...asset]]/route";
import {
  GET as profile,
  PUT as changeLogin,
} from "../../app/api/v2/profile/route";
import { GET as list, POST as change } from "../../app/api/v2/files/route";
import {
  GET as download,
  PUT as upload,
} from "../../app/api/v2/files/[id]/route";
import { newNote } from "../../../../packages/app/src/model";
import type { ShareStatus } from "../../../../packages/app/src/sharing";

const origin = "https://doompile.example.test";
function request(
  token: string,
  method = "GET",
  body?: unknown,
  headers?: Record<string, string>,
) {
  return new Request(origin + "/api/test", {
    method,
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
const share = (id: string, kind = "note") => ({
  params: Promise.resolve({ kind, id }),
});
const item = (id: string) => ({ params: Promise.resolve({ id }) });
const open = (login: string, slug: string, ...asset: string[]) =>
  view(request(""), { params: Promise.resolve({ login, slug, asset }) });
async function data(response: Promise<Response>) {
  const result = await response;
  const parsed = await result.json();
  assert.ok(result.ok, JSON.stringify(parsed));
  return parsed;
}
function edit(
  token: string,
  state: ShareStatus,
  id: string,
  change: Record<string, unknown>,
  kind = "note",
) {
  return update(
    request(token, "POST", {
      action: "publish",
      login: state.login,
      expected: state.publication?.token ?? null,
      slug: state.suggested,
      ...change,
    }),
    share(id, kind),
  );
}
function save(
  owner: string,
  previous: Note,
  title: string,
  text: string,
  extra: Note["content"]["content"] = [],
  trash = false,
  attrs?: Note["content"]["attrs"],
) {
  const note = {
    ...previous,
    title,
    content: {
      type: "doc",
      attrs: trash ? { trashedAt: new Date().toISOString() } : attrs,
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text, marks: [{ type: "bold" }] }],
        },
        ...extra,
      ],
    },
  };
  return notes(owner).save(parseNote(note, note.id), previous.revision).note;
}

test("the publication host is independent of the authenticated application origin", async () => {
  const fixture = testEnvironment();
  const { user, token } = fixture.account("publication-host");
  const before = process.env.DOOMPILE_SHARING_URL;
  try {
    process.env.DOOMPILE_SHARING_URL = "https://links.example.test/";
    const note = save(user.id, newNote(), "Public", "Number one");
    const published = await data(status(request(token), share(note.id)));
    assert.equal(published.origin, "https://links.example.test");
    assert.equal(
      (await data(profile(request(token)))).origin,
      published.origin,
    );
    assert.equal(
      publicOrigin(request(token)),
      new URL(process.env.DOOMPILE_PUBLIC_URL || origin).origin,
    );
    assert.equal(
      sameOrigin(request("", "PUT", {}, { Origin: published.origin })),
      false,
    );
    process.env.DOOMPILE_SHARING_URL = "https://links.example.test/unexpected";
    assert.equal((await profile(request(token))).status, 500);
  } finally {
    if (before === undefined) delete process.env.DOOMPILE_SHARING_URL;
    else process.env.DOOMPILE_SHARING_URL = before;
    files(user.id).close();
    fixture.cleanup();
  }
});

test("the public pointer selects an exact snapshot, isolates media, tracks changes and never follows restoration", async () => {
  const fixture = testEnvironment(),
    { user, token } = fixture.account("author"),
    other = fixture.account("other");
  const photo = randomUUID(),
    privatePhoto = randomUUID();
  try {
    for (const id of [photo, privatePhoto]) {
      const png = Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]),
        Buffer.from("IHDRabcdefgh" + id),
      ]);
      await media(user.id).upload(
        id,
        new Request(origin, {
          method: "PUT",
          body: png,
          headers: { "Content-Type": "image/png" },
        }),
      );
    }
    const file = randomUUID(),
      comment = randomUUID();
    const bytes = "Only this snapshot";
    for (const fileId of [file, comment]) {
      await media(user.id).upload(
        fileId,
        new Request(origin, {
          method: "PUT",
          body: bytes,
          headers: { "Content-Type": "application/octet-stream" },
        }),
      );
    }
    const a = save(
      user.id,
      newNote(),
      "Кофе / 2026",
      "<script>test</script>",
      [
        { type: "photo", attrs: { photoId: photo, caption: '" onerror="bad' } },
        {
          type: "attachment",
          attrs: { fileId: file, name: "План & смета.txt", size: bytes.length },
        },
        { type: "paragraph", attrs: { private: "never publish attrs" } },
      ],
      false,
      {
        activity: [
          {
            id: randomUUID(),
            at: new Date().toISOString(),
            kind: "comment",
            author: "me",
            text: "private-discussion",
            files: [{ fileId: comment, name: "memo.txt", size: bytes.length }],
          },
        ],
      },
    );
    const ctx = share(a.id);
    const first: ShareStatus = await data(status(request(token), ctx));
    assert.equal(first.suggested, "кофе-2026");
    assert.equal(first.publication, null);
    assert.equal((await open(first.login, first.suggested)).status, 404);
    assert.equal((await status(request(other.token), ctx)).status, 404);
    assert.equal((await status(request(""), ctx)).status, 401);
    assert.equal(
      (
        await update(
          request(token, "POST", {}, { "X-Doompile-User-ID": other.user.id }),
          ctx,
        )
      ).status,
      401,
    );
    const publish = { versionId: first.currentVersionId, snapshot: a };
    assert.equal(
      (await edit(token, first, a.id, { ...publish, slug: "../../api" }))
        .status,
      400,
    );
    assert.equal(
      (
        await edit(token, first, a.id, {
          ...publish,
          snapshot: { ...a, title: "not the same" },
        })
      ).status,
      409,
    );
    const active: ShareStatus = await data(edit(token, first, a.id, publish));
    assert.equal(active.publication!.ahead, 0);
    const page = await open(first.login, first.suggested);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("cache-control")!, /no-store/);
    const html = await page.text();
    assert.match(html, /<strong>&lt;script&gt;test&lt;\/script&gt;<\/strong>/);
    assert.doesNotMatch(html, /<script>|" onerror="|never publish attrs/);
    for (const value of [
      user.email,
      user.id,
      a.id,
      privatePhoto,
      comment,
      "private-discussion",
      "memo.txt",
    ])
      assert.ok(!html.includes(value));
    assert.match(html, /План &amp; смета.txt/);
    assert.match(html, /<img [^>]+><figcaption>/);
    const attachment = await open(first.login, first.suggested, "media", file);
    assert.equal(await attachment.text(), bytes);
    assert.match(
      attachment.headers.get("content-disposition")!,
      /^attachment;/,
    );
    assert.ok(
      attachment.headers
        .get("content-disposition")!
        .endsWith(encodeURIComponent("План & смета.txt")),
    );
    assert.equal(
      (await open(first.login, first.suggested, "media", comment)).status,
      404,
    );
    assert.equal(
      (await open(first.login, first.suggested, "media", photo)).status,
      200,
    );
    assert.equal(
      (await open(first.login, first.suggested, "media", privatePhoto)).status,
      404,
    );
    const book = notes(user.id);
    const author = { ...emptyProfile("agent"), id: randomUUID(), name: "Закрытая папка" };
    const identity = await saveIdentity(book, { name: "Автор правки", revision: 0, avatar: "" });
    book.transaction(() =>
      commitEdit(book, author, { ...a, title: "только для автора" }),
    );
    const b = book.get(a.id)!;
    const byAgent = await data(status(request(token), ctx));
    assert.equal(byAgent.publication.ahead, 1);
    assert.equal(byAgent.publication.versionId, first.currentVersionId);
    assert.equal(book.history(a.id).versions[0].agent, identity.name);
    assert.equal(await (await open(first.login, first.suggested)).text(), html);
    save(user.id, newNote(), "другой документ", "это не ещё одна версия");
    const c = save(user.id, b, "нужный заголовок", "готово");
    const draft: ShareStatus = await data(status(request(token), ctx));
    assert.equal(draft.publication!.ahead, 2);
    assert.equal(await (await open(first.login, first.suggested)).text(), html);
    assert.equal((await edit(token, first, a.id, publish)).status, 409);
    const latest = await data(
      edit(token, draft, a.id, {
        versionId: draft.currentVersionId,
        snapshot: c,
      }),
    );
    const updatedHtml = await (await open(first.login, first.suggested)).text();
    assert.match(updatedHtml, /готово/);
    assert.doesNotMatch(updatedHtml, /Закрытая папка|Автор правки/);
    assert.equal(
      (await open(first.login, first.suggested, "media", photo)).status,
      404,
    );
    assert.equal(
      (await open(first.login, first.suggested, "media", file)).status,
      404,
    );
    const old = await data(
      edit(token, latest, a.id, { ...publish, slug: "archive" }),
    );
    assert.equal(old.publication.ahead, 2);
    assert.equal((await open(first.login, first.suggested)).status, 404);
    assert.match(await (await open(first.login, "archive")).text(), /Кофе/);
    assert.equal(notes(user.id).get(a.id)!.title, c.title);
    const renamed = await data(
      edit(token, old, a.id, { action: "rename", slug: "новый-адрес" }),
    );
    assert.equal(renamed.publication.versionId, first.currentVersionId);
    assert.equal((await open(first.login, "archive")).status, 404);
    const archived = save(user.id, c, c.title, "готово", [], true);
    assert.equal((await open(first.login, renamed.suggested)).status, 404);
    save(user.id, archived, c.title, "восстановлено");
    assert.equal((await data(status(request(token), ctx))).publication, null);
    const historical = new Request(
      origin + "/api/test?version=" + first.currentVersionId,
      {
        headers: { Authorization: "Bearer " + token },
      },
    );
    assert.equal((await data(status(historical, ctx))).suggested, "кофе-2026");
  } finally {
    files(user.id).close();
    files(other.user.id).close();
    media(user.id).close();
    fixture.cleanup();
  }
});

test("file hierarchy, authenticated downloads, login ownership and revocation include nested trash", async () => {
  const fixture = testEnvironment(),
    alice = fixture.account("files-owner"),
    bob = fixture.account("files-bob");
  const { token, user } = alice,
    id = randomUUID(),
    otherId = randomUUID();
  const modify = (input: unknown) => change(request(token, "POST", input));
  const folder = async (name: string, parentId: string | null = null) =>
    (await data(modify({ action: "folder", name, parentId }))).item
      .id as string;
  try {
    const top = await folder("Семья"),
      deep = await folder("Документы", top);
    assert.equal(
      (await modify({ action: "move", ids: [top], parentId: deep })).status,
      409,
    );
    assert.equal(
      (await modify({ action: "folder", name: "../xxx", parentId: null }))
        .status,
      400,
    );
    const put = (key: string, name: string, body: string) =>
      upload(
        request(token, "PUT", body, {
          "X-Doompile-Filename": encodeURIComponent(name),
          "X-Doompile-Folder": deep,
        }),
        item(key),
      );
    assert.equal((await list(request(""))).status, 401);
    const bytes = "<html><script>1</script></html>";
    await data(put(id, "Тест.html", bytes));
    await data(put(id, "Тест.html", bytes));
    await data(put(otherId, "Тест.html", "second"));
    assert.equal((await put(id, "Тест.html", "different")).status, 409);
    assert.equal((await data(list(request(token)))).items.length, 4);
    assert.equal((await download(request(bob.token), item(id))).status, 404);
    assert.equal((await data(list(request(bob.token)))).items.length, 0);
    assert.equal(
      (await download(request(token), item(id))).headers.get("content-type"),
      "application/octet-stream",
    );
    const { login: previous } = await data(profile(request(token)));
    for (const login of ["api", "admin", "doompile", "mcp", "a/b", "a@b.c"])
      assert.equal(
        (await changeLogin(request(token, "PUT", { login, previous }))).status,
        400,
      );
    const { login } = await data(
      changeLogin(request(token, "PUT", { login: "Ivan", previous })),
    );
    assert.equal(login, "ivan");
    const original: ShareStatus = await data(
      status(request(token), share(id, "file")),
    );
    const published = await data(edit(token, original, id, {}, "file"));
    assert.equal((await open(login, published.suggested)).status, 200);
    const file = await open(login, published.suggested, "download");
    assert.equal(await file.text(), bytes);
    assert.match(
      file.headers.get("content-disposition")!,
      /^attachment;.*filename\*/,
    );
    assert.equal(
      (await open(login, published.suggested, "media", id)).status,
      404,
    );
    const other = await data(status(request(token), share(otherId, "file")));
    assert.notEqual(other.suggested, published.suggested);
    assert.equal(
      (await edit(token, other, otherId, { slug: published.suggested }, "file"))
        .status,
      409,
    );
    assert.equal(
      (await status(request(token), share(top, "file"))).status,
      404,
    );
    await data(modify({ action: "rename", id, name: "личное.html" }));
    await data(modify({ action: "move", ids: [id, otherId], parentId: top }));
    assert.doesNotMatch(
      await (await open(login, published.suggested)).text(),
      /личное/,
    );
    await data(
      changeLogin(
        request(token, "PUT", { login: "new-ivan", previous: login }),
      ),
    );
    assert.equal((await open(login, published.suggested)).status, 404);
    const bobProfile = await data(profile(request(bob.token)));
    assert.equal(
      (
        await changeLogin(
          request(bob.token, "PUT", { previous: bobProfile.login, login }),
        )
      ).status,
      409,
    );
    assert.equal(
      (await open("new-ivan", published.suggested, "download")).status,
      200,
    );
    const fresh = await data(status(request(token), share(id, "file")));
    await data(edit(token, fresh, id, { action: "revoke" }, "file"));
    assert.equal(
      (await open("new-ivan", published.suggested, "download")).status,
      404,
    );
    const reissued = await data(
      edit(
        token,
        await data(status(request(token), share(id, "file"))),
        id,
        {},
        "file",
      ),
    );
    await data(modify({ action: "trash", ids: [top] }));
    assert.equal((await data(list(request(token)))).items.length, 1);
    assert.equal((await download(request(token), item(id))).status, 404);
    assert.equal((await open("new-ivan", reissued.suggested)).status, 404);
    await data(modify({ action: "restore", ids: [top] }));
    assert.equal((await data(list(request(token)))).items.length, 4);
    assert.equal((await open("new-ivan", reissued.suggested)).status, 404);
    assert.equal(
      await (await download(request(token), item(id))).text(),
      bytes,
    );
  } finally {
    files(user.id).close();
    files(bob.user.id).close();
    fixture.cleanup();
  }
});
