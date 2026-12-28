import { once } from "node:events";
import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";

// Loopback-only storage for API tests and the Apple preview. Use the real
// AWS client, including its multipart requests and XML response parser.
export async function multipartFixture() {
  const transfers = new Map<
    string,
    { key: string; parts: Map<number, Buffer> }
  >();
  const stored = new Map<string, Buffer>();
  const digest = (body: Buffer) =>
    '"' + createHash("sha256").update(body).digest("hex") + '"';
  const server = createServer(async (req, res) => {
    try {
      const { pathname: key, searchParams: query } = new URL(
        req.url!,
        "http://127.0.0.1",
      );
      const method = req.method;
      const xml = (text: string) => {
        res.writeHead(200, { "Content-Type": "application/xml" });
        res.end(text);
      };
      const missing = () => {
        res.writeHead(404, { "Content-Type": "application/xml" });
        res.end("<Error><Code>NoSuchUpload</Code></Error>");
      };
      if (!key.startsWith("/preview-store/preview/")) return missing();
      const raw: Buffer[] = [];
      for await (const chunk of req) raw.push(Buffer.from(chunk));
      if (method === "POST" && query.has("uploads")) {
        const id = randomUUID();
        transfers.set(id, { key, parts: new Map() });
        return xml(
          "<InitiateMultipartUploadResult><UploadId>" +
            id +
            "</UploadId></InitiateMultipartUploadResult>",
        );
      }
      const id = query.get("uploadId");
      if (id) {
        const transfer = transfers.get(id);
        if (!transfer || transfer.key !== key) return missing();
        const { parts } = transfer;
        if (method === "PUT") {
          const value = Buffer.concat(raw);
          parts.set(Number(query.get("partNumber")), value);
          res.writeHead(200, { ETag: digest(value) }).end();
          return;
        }
        const ordered = [...parts].sort(([a], [b]) => a - b);
        if (method === "GET") {
          return xml(
            "<ListPartsResult>" +
              ordered
                .map(
                  ([n, bytes]) =>
                    `<Part><PartNumber>${n}</PartNumber><ETag>${digest(bytes)}</ETag><Size>${bytes.length}</Size></Part>`,
                )
                .join("") +
              "</ListPartsResult>",
          );
        }
        transfers.delete(id);
        if (method === "DELETE") {
          res.writeHead(204).end();
          return;
        }
        if (method === "POST") {
          stored.set(key, Buffer.concat(ordered.map(([, bytes]) => bytes)));
          return xml(
            "<CompleteMultipartUploadResult><ETag>" +
              digest(stored.get(key)!) +
              "</ETag></CompleteMultipartUploadResult>",
          );
        }
      }
      const copy = req.headers["x-amz-copy-source"];
      if (method === "PUT" && typeof copy === "string") {
        const original = stored.get("/" + copy.replace(/^\//, ""));
        if (
          !original ||
          req.headers["x-amz-copy-source-if-match"] !== digest(original)
        )
          return missing();
        stored.set(key, original);
        return xml(
          "<CopyObjectResult><ETag>" +
            digest(original) +
            "</ETag></CopyObjectResult>",
        );
      }
      if (method === "DELETE") {
        stored.delete(key);
        res.writeHead(204).end();
        return;
      }
      const object = stored.get(key);
      if (method === "GET" && object) {
        res
          .writeHead(200, {
            ETag: digest(object),
            "Content-Length": object.length,
          })
          .end(object);
        return;
      }
      missing();
    } catch {
      res.destroy();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.unref();
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing storage fixture port");
  const config = {
    DOOMPILE_STORAGE: "s3",
    DOOMPILE_S3_ENDPOINT: "http://127.0.0.1:" + address.port,
    DOOMPILE_S3_BUCKET: "preview-store",
    DOOMPILE_S3_BUCKET_PREFIX: "preview",
    DOOMPILE_S3_ACCESS_KEY: "fixture",
    DOOMPILE_S3_SECRET_KEY: "fixture",
  };
  const previous = Object.entries(config).map(
    ([key]) => [key, process.env[key]] as const,
  );
  Object.assign(process.env, config);
  return {
    transfers,
    stored,
    close() {
      server.closeAllConnections();
      server.close();
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}
