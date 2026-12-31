import { describe, expect, it, vi } from "vitest";
import { installMicrophonePermissions, type PermissionSession } from "../index.js";

type Request = Parameters<PermissionSession["setPermissionRequestHandler"]>[0];
type Check = Parameters<PermissionSession["setPermissionCheckHandler"]>[0];

const APP = "app://host/index.html";
const contents = {};

function install(handlers: Parameters<typeof installMicrophonePermissions>[1] = {}) {
  let request!: Request;
  let check!: Check;
  const isTrustedFrame = vi.fn(({ frameUrl }: { frameUrl: string }) => frameUrl === APP);
  installMicrophonePermissions({
    session: { setPermissionRequestHandler: (next) => { request = next; }, setPermissionCheckHandler: (next) => { check = next; } },
    isTrustedFrame,
  }, handlers);
  const ask = (permission: string, details: Record<string, unknown> | undefined) => {
    const callback = vi.fn();
    request(contents, permission, callback, details as never);
    expect(callback).toHaveBeenCalledTimes(1);
    return callback.mock.calls[0]![0] as boolean;
  };
  const query = (permission: string, details: Record<string, unknown> | undefined) => check(contents, permission, "app://host", details as never);
  return { ask, query, isTrustedFrame };
}

const microphone = { mediaTypes: ["audio"], isMainFrame: true, requestingUrl: APP };

describe("microphone permission for Electron", () => {
  it("allows the app's main frame to record audio and nothing else through media", () => {
    const { ask, query } = install();
    expect(ask("media", microphone)).toBe(true);
    expect(query("media", { mediaType: "audio", isMainFrame: true, requestingUrl: APP })).toBe(true);
    // A check that does not say which device is not a camera check.
    expect(query("media", { mediaType: "unknown", isMainFrame: true, requestingUrl: APP })).toBe(true);
    expect(query("media", { isMainFrame: true, requestingUrl: APP })).toBe(true);
    expect(query("media", { mediaType: "video", isMainFrame: true, requestingUrl: APP })).toBe(false);
  });

  it.each([
    ["a camera", { mediaTypes: ["video"] }],
    ["a camera with the microphone", { mediaTypes: ["audio", "video"] }],
    ["no media types", { mediaTypes: undefined }],
    ["empty media types", { mediaTypes: [] }],
    ["audio twice", { mediaTypes: ["audio", "audio"] }],
    ["a subframe", { isMainFrame: false }],
    ["a frame not said to be the main one", { isMainFrame: undefined }],
    ["another origin", { requestingUrl: "https://elsewhere.example/" }],
    ["a missing address", { requestingUrl: undefined }],
    ["an empty address", { requestingUrl: "" }],
  ])("refuses a media request from %s", (_name, change) => {
    expect(install().ask("media", { ...microphone, ...change })).toBe(false);
  });

  it.each([
    ["a subframe", { isMainFrame: false }],
    ["another origin", { requestingUrl: "https://elsewhere.example/" }],
    ["a missing address", { requestingUrl: undefined }],
    ["an empty address", { requestingUrl: "" }],
  ])("refuses a media check from %s", (_name, change) => {
    expect(install().query("media", { mediaType: "audio", isMainFrame: true, requestingUrl: APP, ...change })).toBe(false);
  });

  it("never asks the host's predicate about a missing address, and refuses without details", () => {
    const { ask, query, isTrustedFrame } = install();
    expect(ask("media", { ...microphone, requestingUrl: "" })).toBe(false);
    expect(ask("media", undefined)).toBe(false);
    expect(query("media", undefined)).toBe(false);
    expect(isTrustedFrame).not.toHaveBeenCalled();
  });

  it("leaves every other permission as Electron would without a handler", () => {
    const { ask, query } = install();
    expect(ask("notifications", undefined)).toBe(true);
    expect(query("clipboard-sanitized-write", { isMainFrame: false })).toBe(true);
  });

  it("hands every other permission to the host's handlers, and never media", () => {
    const requestHandler = vi.fn((_contents: unknown, _permission: string, callback: (granted: boolean) => void) => callback(false));
    const checkHandler = vi.fn(() => false);
    const { ask, query } = install({ requestHandler, checkHandler });
    expect(ask("geolocation", { requestingUrl: APP })).toBe(false);
    expect(query("notifications", { requestingUrl: APP })).toBe(false);
    expect(requestHandler).toHaveBeenCalledExactlyOnceWith(contents, "geolocation", expect.any(Function), { requestingUrl: APP });
    expect(checkHandler).toHaveBeenCalledExactlyOnceWith(contents, "notifications", "app://host", { requestingUrl: APP });
    expect(ask("media", microphone)).toBe(true);
    expect(query("media", { mediaType: "video", isMainFrame: true, requestingUrl: APP })).toBe(false);
    expect(requestHandler).toHaveBeenCalledTimes(1);
    expect(checkHandler).toHaveBeenCalledTimes(1);
  });
});
