// Test-only adapter for the native preview. The app remains offline on the
// Simulator. Only a fresh, finalized copy passes through the real HTTP media
// routes and the shared native store. No credentials enter xctestrun or logs.
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GET, PUT } from "../apps/web/app/api/v2/media/[id]/route";
import { identities } from "../apps/web/lib/server/identity";
import { media } from "../apps/web/lib/server/media";
import { testEnvironment } from "../apps/web/lib/server/test-accounts";
import { verifyUpload } from "../packages/app/src/uploads";
import { uuidPattern } from "../packages/app/src/daily";

type Clip = { id: string; kind: "voice" | "meeting"; bytes: Buffer };
export type ProbeCommand = {
  directory: string; port: number; owner: string; id: string; token?: string;
};
type NativeCommand = (input: ProbeCommand) => Promise<{ marked?: boolean; error?: string; asset?: unknown }>;

export async function previewServer(root: string) {
  const fixture = testEnvironment();
  const sender = fixture.account("ios-meeting");
  const owner = sender.user.id;
  const receiver = identities().issue(owner, "device");
  const previous = process.env.DOOMPILE_PUBLIC_URL;
  let endpoint = "", clip: Clip | undefined;
  const statuses: number[] = [];
  const server = createServer(async (req, res) => {
    try {
      if (!clip || req.url !== "/api/v2/media/" + clip.id ||
          req.headers["x-doompile-user-id"] !== owner || !["PUT", "GET"].includes(req.method ?? "")) {
        res.writeHead(404).end();
        return;
      }
      const headers = new Headers();
      for (const key of ["authorization", "content-type", "content-length", "x-doompile-user-id"])
        if (typeof req.headers[key] === "string") headers.set(key, req.headers[key]);
      const chunks = [];
      let count = 0;
      for await (const chunk of req) {
        count += chunk.length;
        if (count > clip.bytes.length) throw new Error("Too large");
        chunks.push(chunk);
      }
      const context = { params: Promise.resolve({ id: clip.id }) };
      const request = new Request(endpoint + req.url, {
        method: req.method, headers, ...(chunks.length && { body: new Uint8Array(Buffer.concat(chunks)) }),
      });
      const response = await (req.method === "PUT" ? PUT : GET)(request, context);
      statuses.push(response.status);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch { res.writeHead(500).end(); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Loopback server unavailable");
  const port = address.port;
  endpoint = "http://127.0.0.1:" + port;
  process.env.DOOMPILE_PUBLIC_URL = endpoint;
  return {
    owner,
    async exercise(sample: Clip, native: NativeCommand) {
      const { id, kind, bytes } = sample;
      if (!uuidPattern.test(id) || clip || !bytes.length || bytes.length > 32 * 1024 * 1024)
        throw new Error("Invalid preview audio");
      const directory = await mkdtemp(join(root, "preview-media-"));
      clip = sample;
      statuses.length = 0;
      try {
        const input = { directory, id, owner, port };
        const file = {
          id, kind, bytes: bytes.length, source: "phone", mimeType: "audio/mp4",
          userId: owner, apiOrigin: endpoint, imported: true, uploaded: false, status: "ready",
        };
        await writeFile(join(directory, id + ".m4a"), bytes, { mode: 0o600 });
        await writeFile(join(directory, id + ".json"), JSON.stringify(file), { mode: 0o600 });
        const refused = await native({ ...input, token: "expired-preview-session" });
        if (refused.error !== "media_http_401") throw new Error("Missing session failure");
        for (let attempt = 0; attempt < 2; attempt++)
          verifyUpload(await native({ ...input, token: sender.token }), id, file.mimeType, bytes.length);
        const remote = await fetch(endpoint + "/api/v2/media/" + id, {
          headers: { Authorization: "Bearer " + receiver.token, "X-Doompile-User-ID": owner },
        });
        if (statuses.join(",") !== "401,200,200,200" || remote.headers.get("content-type") !== file.mimeType ||
            !bytes.equals(Buffer.from(await remote.arrayBuffer()))) throw new Error("Readback mismatch");
        if (!(await native(input)).marked) throw new Error("Journal update failed");
        return { kind, bytes: bytes.length, unauthorized: 401, put: 200, replay: 200, get: 200, identical: true, marked: true };
      } finally {
        clip = undefined;
        await rm(directory, { recursive: true, force: true });
      }
    },
    close() {
      server.closeAllConnections();
      server.close();
      media(owner).close();
      fixture.cleanup();
      if (previous === undefined) delete process.env.DOOMPILE_PUBLIC_URL;
      else process.env.DOOMPILE_PUBLIC_URL = previous;
    },
  };
}
