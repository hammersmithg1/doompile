import { once } from "node:events";
import { createServer } from "node:http";
import { newNote } from "../packages/app/src/model";
import { testEnvironment } from "../apps/web/lib/server/test-accounts";
import { multipartFixture } from "../apps/web/test/fixture-s3";
import { files } from "../apps/web/lib/server/files";
import { notes, parseNote } from "../apps/web/lib/server/notes";
import {
  publicationStatus,
  setPublication,
  resolvePublication,
} from "../apps/web/lib/server/publications";
import * as listing from "../apps/web/app/api/v2/files/route";
import * as file from "../apps/web/app/api/v2/files/[id]/route";
import * as profile from "../apps/web/app/api/v2/profile/route";
import * as publication from "../apps/web/app/api/v2/publications/[kind]/[id]/route";
import * as notebook from "../apps/web/app/api/v2/notes/route";
import * as document from "../apps/web/app/api/v2/notes/[id]/route";
import * as history from "../apps/web/app/api/v2/notes/[id]/history/route";
import * as version from "../apps/web/app/api/v2/notes/[id]/history/[version]/route";

// Only the Debug app in the isolated Apple preview connects to this loopback
// server. Use the real authenticated route handlers and an ephemeral account.
async function start() {
  if (process.env.PREVIEW_SCENARIO !== "files")
    throw new Error("Missing files preview");
  const origin = "http://127.0.0.1:4217";
  process.env.DOOMPILE_PUBLIC_URL = origin;
  const fixture = testEnvironment();
  const storage = await multipartFixture();
  const { user, token } = fixture.account("files-preview");
  const owner = user.id;
  const store = files(owner);
  function cleanup() {
    store.close();
    storage.close();
    fixture.cleanup();
  }
  process.once("exit", cleanup);
  if (notes(owner).list().length || store.list().length)
    throw new Error("Expected empty preview");
  const initial = {
    ...newNote(),
    id: "00000000-0000-4000-8000-000000000209",
    title: "Выходные в горах",
  };
  function save(revision: number, text: string) {
    const value = {
      ...initial,
      updatedAt: new Date().toISOString(),
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
    };
    return notes(owner).save(parseNote(value, initial.id), revision).note;
  }
  const first = save(0, "Суббота. Встречаемся в восемь на вокзале.");
  const current = publicationStatus(owner, "note", first.id, origin);
  setPublication(
    owner,
    "note",
    first.id,
    {
      action: "publish",
      expected: null,
      login: current.login,
      slug: current.suggested,
      versionId: current.currentVersionId,
      snapshot: first,
    },
    origin,
  );
  save(
    first.revision,
    "Встречаемся в восемь. Купить билеты и уточнить прогноз.",
  );
  const firstPart = Buffer.alloc(8 * 1024 * 1024, 65);
  const lastPart = Buffer.from("Doompile native file preview");
  let started = false,
    uploaded = false,
    downloaded = false,
    published = false;
  async function handle(request: Request) {
    const { pathname } = new URL(request.url);
    const method = request.method;
    if (pathname === "/session" && method === "GET")
      return Response.json(
        { user: { id: owner }, token },
        { headers: { "Cache-Control": "no-store" } },
      );
    if (pathname === "/api/v2/profile")
      return method === "PUT" ? profile.PUT(request) : profile.GET(request);
    if (pathname === "/api/v2/files")
      return method === "POST" ? listing.POST(request) : listing.GET(request);
    if (pathname === "/api/v2/notes") return notebook.GET(request);
    const [, api, v2, kind, id, part, sub] = pathname.split("/");
    if (api !== "api" || v2 !== "v2" || !id)
      return new Response(null, { status: 404 });
    const context = { params: Promise.resolve({ id }) };
    if (kind === "notes") {
      if (part === "history" && sub) {
        const params = Promise.resolve({ id, version: sub });
        return method === "PUT"
          ? version.PUT(request, { params })
          : version.GET(request, { params });
      }
      if (part === "history") return history.GET(request, context);
      return method === "PUT"
        ? document.PUT(request, context)
        : document.GET(request, context);
    }
    if (kind === "publications") {
      const params = Promise.resolve({ kind: id, id: part });
      const result = await publication[method === "POST" ? "POST" : "GET"](
        request,
        { params },
      );
      if (method === "POST" && id === "file" && result.ok) {
        const status = publicationStatus(owner, "file", part, origin);
        if (status.publication) {
          resolvePublication(status.login, status.publication.slug);
          published = true;
        }
      }
      return result;
    }
    if (kind === "files") {
      if (method === "POST") {
        const bytes = Buffer.from(await request.clone().arrayBuffer());
        if (!bytes.equals(started ? lastPart : firstPart))
          return new Response(null, { status: 400 });
        const result = await file.POST(request, context);
        if (started)
          uploaded = result.status === 200 && storage.transfers.size === 0;
        else started = result.status === 202 && storage.transfers.size === 1;
        return result;
      }
      if (method !== "GET") return new Response(null, { status: 400 });
      const result = await file.GET(request, context);
      downloaded =
        result.ok &&
        Buffer.from(await result.clone().arrayBuffer()).equals(
          Buffer.concat([firstPart, lastPart]),
        );
      return result;
    }
    return new Response(null, { status: 404 });
  }
  const server = createServer(async (req, res) => {
    try {
      if (req.headers.host !== "127.0.0.1:4217" || req.headers.origin) {
        res.writeHead(403).end();
        return;
      }
      if (req.url === "/ready") {
        res.writeHead(200).end();
        return;
      }
      if (req.url === "/verified") {
        res.writeHead(uploaded && downloaded && published ? 200 : 409).end();
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > firstPart.length)
          throw new Error("Oversized preview fixture");
        chunks.push(chunk);
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers))
        if (typeof value === "string") headers.set(key, value);
      const response = await handle(
        new Request(origin + req.url, {
          method: req.method,
          headers,
          ...(chunks.length && { body: new Uint8Array(Buffer.concat(chunks)) }),
        }),
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500).end();
    }
  });
  server.listen(4217, "127.0.0.1");
  await once(server, "listening");
  process.once("SIGTERM", () => {
    server.closeAllConnections();
    server.close();
  });
}
void start().catch(() => {
  console.error("Could not start the disposable files preview");
  process.exit(1);
});
