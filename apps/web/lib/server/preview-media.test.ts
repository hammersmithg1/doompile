import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { previewServer } from "../../../../scripts/preview-media-server";

// Self-test the isolated HTTP coordinator on Linux. Native recording, playback
// and the actual journal write are checked separately in the iOS meeting job.
test("preview audio reaches a disposable account twice and a second session reads the identical bytes", async () => {
  const probe = await previewServer(tmpdir());
  try {
    const bytes = await readFile(join("apps", "native", "fixtures", "browser-compat.mp4"));
    const id = randomUUID();
    let steps = 0;
    const result = await probe.exercise({ id, bytes, kind: "voice" }, async input => {
      assert.equal(input.owner, probe.owner);
      assert.equal(input.id, id);
      steps++;
      if (!input.token) {
        assert.equal(steps, 4);
        return { marked: true };
      }
      const response = await fetch("http://127.0.0.1:" + input.port + "/api/v2/media/" + id, {
        method: "PUT",
        headers: {
          "X-Doompile-User-ID": input.owner, Authorization: "Bearer " + input.token, "Content-Type": "audio/mp4",
        },
        body: new Uint8Array(await readFile(join(input.directory, input.id + ".m4a"))),
      });
      if (!response.ok) return { error: "media_http_" + response.status };
      return response.json();
    });
    assert.deepEqual(result, { kind: "voice", bytes: bytes.length, unauthorized: 401, put: 200, replay: 200, get: 200, identical: true, marked: true });
    assert.equal(steps, 4);
  } finally { probe.close(); }
});
