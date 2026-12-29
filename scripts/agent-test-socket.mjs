// Local Playwright fixture, outside the application bundle. No credentials,
// model connection or connector traffic. All notebook/approval logic runs in
// the production API against the same disposable store as the editor.
import { createServer } from "node:net";
import { createInterface } from "node:readline";

export function testAgentSocket(path) {
  const pending = new Set();
  const server = createServer((socket) => {
    socket.on("error", () => {});
    const write = (data) => socket.write(JSON.stringify(data) + "\n");
    createInterface({ input: socket }).on("line", (line) => {
      const req = JSON.parse(line);
      if (req.method === "login") {
        if (req.provider === "claude") {
          pending.add(req.id);
          write({ result: { url: "https://claude.ai/oauth/authorize?fixture=1" } });
        } else write({ result: { url: "https://auth.openai.com/codex/device", code: "EXAMPLE-TEST" } });
      }
      if (req.method === "forget" || req.method === "authorize") {
        pending.delete(req.id);
        write({ result: true });
      }
      if (req.method === "status" || req.method === "refresh" || req.method === "attach")
        write({
          result: {
            status: pending.has(req.id) ? "login" : "ready",
            services: req.provider === "claude" ? [] : [{ id: "fixture", name: "Тестовые задачи", tools: 2 }],
          },
        });
      if (req.method === "quota")
        write({
          result: {
            checkedAt: Date.now(),
            windows: [
              { minutes: 300, used: 18, resetsAt: Date.now() + 10800000 },
              { minutes: 10080, used: 43, resetsAt: Date.now() + 345600000 },
            ],
          },
        });
      if (req.method === "service") write({ result: { value: { reference: "task-42" } } });
      if (req.method === "run") {
        const input = JSON.parse(req.input);
        const prompt = input.activity.filter((e) => e.kind === "user").at(-1)?.text;
        if (req.develop)
          (write({ step: "Поиск по проекту" }),
            write({
              result: {
                final: "Патч подготовлен",
                proposal: { revision: "a".repeat(40), patch: "--- a/fixture\n+++ b/fixture\n" },
              },
            }));
        else if (
          input.preview &&
          !req.tools.length &&
          !input.device &&
          !input.selection &&
          !input.services.length
        )
          write({ result: { final: "Ответ на пример без действий" } });
        else if (input.continuation) write({ result: { final: "Готово. Изменения подтверждены." } });
        else if (input.activity.at(-1)?.kind === "result")
          write({ result: { final: "Получено подтверждение устройства." } });
        else if (prompt === "Тёмная тема")
          write({ ref: 1, tool: "control_device", args: { action: "theme", value: "dark" } });
        else if (prompt === "Сочетание")
          write({
            ref: 1,
            tool: "control_device",
            args: { action: "shortcut", command: "capture", value: "l" },
          });
        else if (prompt === "Делай")
          write({
            ref: 1,
            tool: "service_call",
            args: { service: "fixture", tool: "create_task", args: { title: "Согласовать макет" } },
          });
        else if (input.selection) {
          write({ step: "Подготовил вариант для выделенного фрагмента." });
          write({ ref: 1, tool: "edit_selection", args: { replacement: "Согласовать макет" } });
        } else write({ result: { final: "Готово" } });
      }
      if (req.ref)
        write({ result: { final: req.ok ? "Изменение выполнено." : "Не удалось выполнить команду." } });
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => resolve(server));
  });
}
