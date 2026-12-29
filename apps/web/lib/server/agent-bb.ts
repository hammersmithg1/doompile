import { z } from "zod";
import { codexHistory } from "../../../../packages/app/src/agent-policy";
import type { AgentReference } from "../../../../packages/app/src/agents";
import { denied } from "./agent-notebook";
import { bridge, authorizedRuntime, runtimeById } from "./agent-runtime";
import { checked } from "./agent-store";
import { uuidSchema } from "./agent-tools";
import type { User } from "./identity";
import type { Notes } from "./notes";
const cursor = z.string().max(2048).nullable();
const header = z.strictObject({
  kind: z.literal("bb"),
  id: uuidSchema,
  label: z.string().min(1).max(120),
  revision: z.number().int().positive(),
});
const page = z.strictObject({ items: z.array(header).max(60), cursor });
const excerpt = header.extend({
  messages: z
    .array(z.strictObject({ role: z.enum(["user", "assistant"]), text: z.string().max(8000) }))
    .min(1)
    .max(100),
  truncated: z.boolean(),
});

export function hostHistory(store: Notes, user: User, id: string) {
  const runtime = authorizedRuntime(user, runtimeById(store, id));
  if (!codexHistory(runtime)) throw denied();
  return runtime;
}
// This is an owner-initiated attachment picker, never a tool available to the model.
export async function bbChats(store: Notes, user: User, raw: unknown) {
  const { id, cursor: after } = checked(z.strictObject({ id: uuidSchema, cursor: cursor.optional() }), raw);
  const runtime = hostHistory(store, user, id);
  const result = await bridge({ method: "bb_list", id, cursor: after }, page, {}, runtime);
  hostHistory(store, user, id);
  return result;
}
export async function bbContext(
  store: Notes,
  user: User,
  id: string,
  item: AgentReference,
  limit: number,
  signal?: AbortSignal,
) {
  const runtime = hostHistory(store, user, id);
  const result = await bridge(
    { method: "bb_read", id, threadId: item.id, revision: item.revision, limit },
    excerpt,
    { signal },
    runtime,
  );
  hostHistory(store, user, id);
  if (
    result.id !== item.id ||
    result.revision !== item.revision ||
    result.messages.reduce((n, m) => n + m.text.length, 0) > limit
  )
    throw denied();
  return { kind: "bb", label: result.label, messages: result.messages, truncated: result.truncated };
}
