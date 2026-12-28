export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.DOOMPILE_AGENT_SOCKET) {
    const { recover } = await import("./lib/server/agent-engine");
    const { setTimeout: wait } = await import("node:timers/promises");
    // Wait for the sibling worker to start. An interrupted external action must
    // expire before a later request on the same connection can take its turn.
    for (const delay of [4000, 50000])
      void wait(delay, undefined, { ref: false })
        .then(recover)
        .catch(() => {});
  }
}
