import type { JSONContent } from "@tiptap/core";

/** 2.2 round-trips task pages, source links, recording envelopes and Trash. */
export const noteApiVersion = "2.2";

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
/** Stable recording identity; file locations and authentication never enter a note. */
export interface RecordingMetadata {
  id: string;
  startedAt: string;
  durationMs: number;
  waveform?: string;
  title?: string;
  status?: "ready" | "interrupted";
}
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
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === "x" ? r : (r & 3) | 8).toString(16);
  });
}
export { documentText } from "../../editor/src/content";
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
