import { NativeEventEmitter, NativeModules } from "react-native";
import type {
  AudioRecording,
  RecordingDriver,
  RecordingDriverState,
  RecordingKind,
} from "./recording-types";

type Bridge = {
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
  claim(id: string, userId: string, apiOrigin: string): Promise<void>;
  upload(
    id: string,
    url: string,
    headers: Record<string, string>,
  ): Promise<void>;
  play(id: string, url: string, headers: Record<string, string>): Promise<void>;
  pause(): Promise<void>;
  exportRecording(id: string): Promise<void>;
  addListener(name: string): void;
  removeListeners(count: number): void;
};
export function nativeRecordingDriver(): RecordingDriver {
  const bridge = NativeModules.DPAudioRecorder as Bridge | undefined;
  const available = () => {
    if (!bridge) throw new Error("Для записи обнови приложение.");
    return bridge;
  };
  return {
    configureAccount: (user, origin) =>
      available().configureAccount(user, origin),
    start: (recording) => available().start(recording),
    setMode: (kind) => available().setMode(kind),
    stop: () => available().stop(),
    cancel: () => available().cancel(),
    discard: (id) => available().discard(id),
    getState: () => available().getState(),
    listPending: () => available().listPending(),
    acknowledge: (id) => available().acknowledge(id),
    markUploaded: (id) => available().markUploaded(id),
    claim: (id, user, origin) => available().claim(id, user, origin),
    upload: (id, url, headers) => available().upload(id, url, headers),
    play: (id, url, headers) => available().play(id, url, headers),
    pause: () => available().pause(),
    exportRecording: (id) => available().exportRecording(id),
    subscribe(listener) {
      if (!bridge) return () => {};
      const subscription = new NativeEventEmitter(bridge).addListener(
        "DoompileRecordingChanged",
        listener,
      );
      return () => subscription.remove();
    },
  };
}
