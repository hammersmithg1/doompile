import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { BrowserRecordingDriver } from "./browser-recording";
import { emptyUploads } from "./uploads";
import { nativeRecordingDriver } from "./native-recording";
import { RecordingController, type RecordingSnapshot } from "./recordings";
import type { RecordingDriver, RecordingEnvironment } from "./recording-types";
import type { NotesRepository } from "./repository";

const idle: RecordingSnapshot = {
  active: null,
  phase: "idle",
  error: null,
  uploads: emptyUploads,
  unassigned: [],
};
const emptySnapshot = () => idle;
const noSubscription = () => () => {};
const browserDrivers = new Map<string, BrowserRecordingDriver>();
const browserMounts = new Map<RecordingDriver, number>();
const controllerMounts = new WeakMap<RecordingController, number>();
let currentBrowserDriver: RecordingDriver | undefined;
let activatingBrowser: Promise<void> = Promise.resolve();
async function deactivateBrowser(driver: RecordingDriver) {
  if (driver.dispose) await driver.dispose();
  else {
    if ((await driver.getState()).recording) await driver.stop();
    await driver.pause();
  }
}
function driverFor(environment: RecordingEnvironment): RecordingDriver {
  if (Platform.OS !== "web") return nativeRecordingDriver();
  const key = `${environment.apiOrigin}|${environment.userId}`;
  let driver = browserDrivers.get(key);
  if (!driver) {
    driver = new BrowserRecordingDriver();
    browserDrivers.set(key, driver);
  }
  return driver;
}
function activateBrowser(driver: RecordingDriver) {
  activatingBrowser = activatingBrowser
    .catch(() => {})
    .then(async () => {
      if (currentBrowserDriver && currentBrowserDriver !== driver) {
        await deactivateBrowser(currentBrowserDriver);
      }
      currentBrowserDriver = driver;
    });
  return activatingBrowser;
}
export function useRecordings(
  repository: NotesRepository,
  environment: RecordingEnvironment | undefined,
  onOpen: (id: string) => void,
) {
  const open = useRef(onOpen);
  open.current = onOpen;
  const driver = useMemo(
    () => (environment ? driverFor(environment) : null),
    [environment?.userId, environment?.apiOrigin],
  );
  const controller = useMemo(
    () =>
      environment && driver
        ? new RecordingController(repository, environment, driver, (id) =>
            open.current(id),
          )
        : null,
    [repository, driver, environment?.offline],
  );
  controller?.updateToken(environment?.token);
  const state = useSyncExternalStore(
    controller?.subscribe ?? noSubscription,
    controller?.getSnapshot ?? emptySnapshot,
    controller?.getSnapshot ?? emptySnapshot,
  );
  useEffect(() => {
    if (!controller || !driver) return;
    controller.activate();
    controllerMounts.set(controller, (controllerMounts.get(controller) ?? 0) + 1);
    let mounted = true;
    const stop = controller.listen();
    if (Platform.OS === "web")
      browserMounts.set(driver, (browserMounts.get(driver) ?? 0) + 1);
    void (Platform.OS === "web" ? activateBrowser(driver) : Promise.resolve())
      .then(() => {
        if (mounted) void controller.connect();
      })
      .catch(() => {
        if (mounted) void controller.connect();
      });
    const resume = () => {
      void controller.refresh();
      void controller.recover();
    };
    const appState = AppState.addEventListener("change", (value) => {
      if (value === "active") resume();
    });
    if (Platform.OS === "web") {
      window.addEventListener("online", resume);
      window.addEventListener("focus", resume);
    }
    const timer = setInterval(() => {
      void controller.recover();
    }, 30000);
    return () => {
      mounted = false;
      stop();
      appState.remove();
      clearInterval(timer);
      controllerMounts.set(controller, Math.max(0, (controllerMounts.get(controller) ?? 1) - 1));
      // StrictMode's immediate remount retains the same controller. A true
      // departure invalidates its pending commands without stopping native audio.
      queueMicrotask(() => {
        if (!controllerMounts.get(controller)) {
          controller.dispose();
          controllerMounts.delete(controller);
        }
      });
      if (Platform.OS === "web") {
        window.removeEventListener("online", resume);
        window.removeEventListener("focus", resume);
      }
      if (Platform.OS === "web") {
        browserMounts.set(
          driver,
          Math.max(0, (browserMounts.get(driver) ?? 1) - 1),
        );
        // A StrictMode remount or token refresh keeps the same recorder. A real
        // account departure finalizes its file before releasing the microphone.
        queueMicrotask(() => {
          if (!browserMounts.get(driver))
            void deactivateBrowser(driver).catch(() => {});
        });
      }
      // Native audio is independent of React mounting and the JS background timer.
    };
  }, [controller, driver]);
  useEffect(() => {
    if (!controller || (!state.active && state.playback?.status !== "playing"))
      return;
    const timer = setInterval(() => {
      if (AppState.currentState === "active" || Platform.OS === "web")
        void controller.refresh();
    }, 1000);
    return () => clearInterval(timer);
  }, [controller, Boolean(state.active), state.playback?.status]);
  return { controller, state };
}
