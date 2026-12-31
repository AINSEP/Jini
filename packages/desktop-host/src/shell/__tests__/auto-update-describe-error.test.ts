import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
import { createAutoUpdateController, type AutoUpdateControllerDeps } from "../auto-update-controller.js";

it("forwards the host's error describer to the update controller", () => {
  const events = new EventEmitter();
  const updater = { autoDownload: false, autoInstallOnAppQuit: false, autoRunAppAfterInstall: false,
    checkForUpdates: async () => null, quitAndInstall: () => {}, on: (name: string, listener: (value: unknown) => void) => events.on(name, listener) };
  const logged: string[] = [];
  createAutoUpdateController({ updater: updater as unknown as AutoUpdateControllerDeps["updater"], platform: "linux", pid: 1, presenceDir: "unused", now: () => 0,
    promptUpdateReady: async () => false, explainOthersOpen: () => {}, quit: () => {}, log: ({ message }) => logged.push(message),
    describeErrorForLog: ({ error }) => `host saw ${(error as Error).name}` });
  events.emit("error", new TypeError("offline"));
  expect(logged).toEqual(["auto-update: host saw TypeError"]);
});

it("passes the masked error message alongside the class and code", () => {
  const events = new EventEmitter();
  const logged: unknown[] = [];
  createAutoUpdateController({
    updater: events as unknown as AutoUpdateControllerDeps["updater"], platform: "linux", pid: 1,
    presenceDir: "unused", now: () => 0, promptUpdateReady: async () => false,
    explainOthersOpen: () => {}, quit: () => {}, log: entry => logged.push(entry),
  });
  events.emit("error", Object.assign(new TypeError("offline password=fixture-secret"), { code: "ETIMEDOUT" }));
  expect(logged).toEqual([{ message: "auto-update: TypeError(ETIMEDOUT)", errorMessage: "offline password=[redacted]" }]);
});
