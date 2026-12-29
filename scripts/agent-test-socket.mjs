// Local Playwright fixture, outside the application bundle. No credentials,
// model connection or connector traffic. All notebook/approval logic runs in
// the production API against the same disposable store as the editor.
import { createServer } from "node:net";
import { createInterface } from "node:readline";

export function testAgentSocket(path) {
  const pending = new Set();
  const chats = ["Правки мобильного редактора", "Обсуждение макета", "Импорт заметок"].map((label, i) => ({
    kind: "bb",
    label,
    id: "54565758-5362-49ce-baab-83372094575" + i,
    revision: Math.floor(Date.now() / 1000) - i * 7200,
  }));
  const server = createServer((socket) => {
    socket.on("error", () => {});
    let trace;
    const write = (data) => socket.write(JSON.stringify(data) + "\n");
    createInterface({ input: socket }).on("line", (line) => {
      const req = JSON.parse(line);
      if (req.method === "bb_list") write({ result: { items: chats, cursor: null } });
      if (req.method === "bb_read")
        write({
          result: {
            ...chats.find((c) => c.id === req.threadId),
            truncated: false,
            messages: [
              { role: "user", text: "Проверить переход из профиля" },
              { role: "assistant", text: "Исправлен значок вкладки." },
            ],
          },
        });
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
        if (
          prompt?.startsWith("Актуализируй") &&
          input.references.some((r) => r.kind === "bb" && r.messages[1].text === "Исправлен значок вкладки.")
        ) {
          const plan = ["Проверить список багов", "Сверить с чатом bb", "Отметить расхождения"];
          const calls = [
            ["update_plan", { steps: plan, completed: 0 }],
            ["inspect_view", {}],
            ["search", { query: "Баги" }],
            ["update_plan", { steps: plan, completed: 2 }],
            ["capabilities", {}],
            ["update_plan", { steps: plan, completed: 3 }],
          ];
          let i = 0;
          trace = () => {
            if (i < calls.length) {
              const [tool, args] = calls[i++];
              if (i === 2) write({ step: "Сверяю список с обсуждением мобильного редактора." });
              setTimeout(() => write({ ref: i, tool, args }), 260);
            } else {
              const first = "**Один баг уже исправлен.**";
              write({ delta: first });
              setTimeout(
                () =>
                  write({
                    result: {
                      final:
                        first +
                        "\n\n- Значок вкладки остаётся видимым при открытии профиля.\n- Отступы в чате ещё нужно проверить.\n\nОбновить список в заметке?",
                    },
                  }),
                2200,
              );
            }
          };
          trace();
        } else if (prompt === "Собери план дня") {
          const turn = input.activity.slice(input.activity.findLastIndex((e) => e.kind === "user"));
          if (!turn.some((e) => e.kind === "question"))
            write({
              ref: 1,
              tool: "ask_user",
              args: { question: "На какую часть дня составить план?", options: ["До обеда", "После обеда"] },
            });
          else if (!turn.some((e) => e.kind === "access"))
            write({
              ref: 1,
              tool: "request_access",
              args: {
                scope: "daily",
                reason: "Нужно прочитать задачи и встречи в Daily Inbox, чтобы выбрать свободное время.",
              },
            });
          else
            write({
              result: {
                final: "План · " + turn.find((e) => e.kind === "answer").text + " · " + turn.at(-1).text,
              },
            });
        } else if (["Открой файлы", "Открой оформление", "Открой задачи", "Покажи Daily"].includes(prompt)) {
          const screen = input.screen;
          if (input.activity.at(-1)?.kind === "result") {
            const rows = screen?.items?.map((f) => f.name).join(", ");
            write({
              result: {
                final: ["Текущий раздел", screen?.page, screen?.section, rows, screen?.theme]
                  .filter(Boolean)
                  .join(" · "),
              },
            });
          } else {
            const page = {
              "Открой файлы": "files",
              "Открой оформление": "profile",
              "Открой задачи": "tasks",
              "Покажи Daily": "daily",
            }[prompt];
            write({
              ref: 1,
              tool: "control_device",
              args: { action: "open", page, ...(page === "profile" ? { section: "appearance" } : {}) },
            });
          }
        } else if (prompt === "Где я?") {
          write({
            result: { final: input.screen ? "Вкладка · " + input.screen.page : "Вкладка откреплена" },
          });
        } else if (req.develop)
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
      if (req.ref && trace && req.ok) trace();
      else if (req.ref)
        write({ result: { final: req.ok ? "Изменение выполнено." : "Не удалось выполнить команду." } });
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => resolve(server));
  });
}
