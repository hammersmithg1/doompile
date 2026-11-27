import type { JSONContent } from "@tiptap/core";

export interface Note {
  id: string;
  title: string;
  content: JSONContent;
  preview: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  deletedAt: string | null;
}
export type SaveStatus = "saving" | "saved" | "offline" | "error";
export interface Storage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  /** Atomically read and replace a shared account cache. */
  updateItem?(
    key: string,
    update: (current: string | null) => string,
  ): Promise<string>;
  subscribe?(key: string, listener: () => void): () => void;
  runExclusive?(key: string, work: () => Promise<void>): Promise<void>;
}
export const emptyDocument = (): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph" }],
});
export function uuid(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === "x" ? r : (r & 3) | 8).toString(16);
  });
}
export function documentText(content: JSONContent): string {
  if (content.type === "hardBreak") return "\n";
  if (typeof content.text === "string") return content.text;
  return (content.content || [])
    .map(documentText)
    .join(["doc", "bulletList", "orderedList", "listItem", "blockquote", "taskList", "taskItem"].includes(content.type ?? "") ? "\n" : "");
}
export function newNote(): Note {
  const now = new Date().toISOString();
  return {
    id: uuid(),
    title: "",
    content: emptyDocument(),
    preview: "",
    createdAt: now,
    updatedAt: now,
    revision: 0,
    deletedAt: null,
  };
}
