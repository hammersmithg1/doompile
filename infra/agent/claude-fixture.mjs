// Offline Claude Messages transport shared by the internal and external CLI probes.
// It requests exactly one tool, then checks the result on the second turn.
import { createServer } from "node:http";
import { once } from "node:events";

export async function claudeFixture(tool, args) {
  const turns = [];
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    if (!req.url.startsWith("/v1/messages") || req.url.startsWith("/v1/messages/count_tokens")) {
      res.writeHead(404);
      res.end();
      return;
    }
    const turn = JSON.parse(Buffer.concat(parts));
    turns.push(turn);
    const first = turns.length === 1;

    res.writeHead(200, { "content-type": "text/event-stream" });
    const event = (record) =>
      res.write("event: " + record.type + "\ndata: " + JSON.stringify(record) + "\n\n");
    event({
      type: "message_start",
      message: {
        id: "msg_" + turns.length,
        type: "message",
        role: "assistant",
        model: turn.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 4, output_tokens: 1 },
      },
    });
    event({
      type: "content_block_start",
      index: 0,
      content_block: first
        ? { type: "tool_use", id: "toolu_fixture", name: tool, input: {} }
        : { type: "text", text: "" },
    });
    event({
      type: "content_block_delta",
      index: 0,
      delta: first
        ? { type: "input_json_delta", partial_json: JSON.stringify(args) }
        : { type: "text_delta", text: "Готово" },
    });
    event({ type: "content_block_stop", index: 0 });
    event({
      type: "message_delta",
      delta: { stop_reason: first ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 6 },
    });
    event({ type: "message_stop" });
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return {
    turns,
    environment: {
      ANTHROPIC_API_KEY: "fixture",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:" + server.address().port,
      ENABLE_TOOL_SEARCH: "false",
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
