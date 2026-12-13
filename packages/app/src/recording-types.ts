export type RecordingKind = "voice" | "meeting";
export type AudioRecording = {
  id: string;
  kind: RecordingKind;
  startedAt: string;
  dailyDate: string;
  durationMs: number;
  status: "recording" | "ready" | "interrupted";
  source: "phone" | "watch" | "browser" | "mac";
  mimeType: string;
  bytes?: number;
  fileURI?: string;
  userId?: string;
  apiOrigin?: string;
  noteId?: string;
  meetingId?: string;
  imported?: boolean;
  uploaded?: boolean;
  playable?: boolean;
  error?: string;
};
export type RecordingEnvironment = {
  userId: string;
  apiOrigin: string;
  token?: string;
  offline?: boolean;
};
export type RecordingTarget = {
  kind: RecordingKind;
  dailyDate: string;
  noteId?: string;
  meetingId?: string;
};
export type AudioPlayback = {
  id: string;
  status: "playing" | "paused" | "stopped";
  durationMs: number;
  positionMs: number;
};
export type EditorMediaState = {
  reveal?: { key: string; path: number[] };
  photos?: Record<string, string | null>;
  recording?: {
    meetingId?: string;
    id: string;
    status: "recording" | "interrupted";
    durationMs: number;
  };
  playback?: AudioPlayback;
  error?: string;
  noteLinks?: Record<string, { title: string; available: boolean }>;
};
export type EditorMediaAction =
  | { type: "meeting-record"; meetingId: string; action: "start" | "stop" }
  | { type: "audio-playback"; audioId: string; action: "play" | "pause" }
  | { type: "note-open"; noteId: string };
export type RecordingDriverState = {
  recording: AudioRecording | null;
  playback?: AudioPlayback;
};
export interface RecordingDriver {
  configureAccount(userId: string, apiOrigin: string): Promise<void>;
  start(recording: AudioRecording): Promise<AudioRecording>;
  setMode(kind: RecordingKind): Promise<AudioRecording>;
  stop(): Promise<AudioRecording>;
  cancel(): Promise<void>;
  discard(id: string): Promise<void>;
  getState(): Promise<RecordingDriverState>;
  listPending(): Promise<AudioRecording[]>;
  acknowledge(id: string): Promise<void>;
  markUploaded(id: string): Promise<void>;
  claim?(id: string, userId: string, apiOrigin: string): Promise<void>;
  upload(
    id: string,
    url: string,
    headers: Record<string, string>,
  ): Promise<void>;
  play(id: string, url: string, headers: Record<string, string>): Promise<void>;
  pause(): Promise<void>;
  exportRecording(id: string): Promise<void>;
  dispose?(): Promise<void>;
  subscribe(listener: () => void): () => void;
}
export function audioTime(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}
