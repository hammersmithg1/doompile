export type AppPage = "notes" | "daily" | "tasks" | "profile";

export interface OpenDocumentTab {
  noteId: string;
  title: string;
  daily: boolean;
}
