// A stdio MCP peer for exactly one turn. Its private socket directory and
// tool list are created by the worker. No URL, OAuth grant or account token.
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
const upstream = createConnection(process.argv[2]);
const reply = (message) => process.stdout.write(JSON.stringify(message) + "\n");
upstream.on("error", () => process.exit(1)).on("close", () => process.exit(0));
createInterface({ input: upstream }).on("line", (line) => reply(JSON.parse(line)));
createInterface({ input: process.stdin })
  .on("line", (line) => {
    try {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) return;
      const result = (data) => reply({ jsonrpc: "2.0", id, result: data });
      if (method === "initialize")
        return result({
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "doompile", version: "1.0.0" },
        });
      if (method === "ping") return result({});
      if (method === "tools/list" || method === "tools/call") {
        upstream.write(JSON.stringify({ id, method, params }) + "\n");
      } else reply({ jsonrpc: "2.0", id, error: { code: -32601, message: "Not available" } });
    } catch {
      process.exit(1);
    }
  })
  .on("close", () => upstream.end());
