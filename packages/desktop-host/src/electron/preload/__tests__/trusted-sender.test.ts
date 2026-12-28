import { describe, expect, it, vi } from "vitest";
import { isTrustedSender } from "../ipc-subscribe.js";

const APP_URL = "app://shell/index.html";
const isAllowedUrl = ({ url }: { url: string }) => url === APP_URL;

function setup() {
  const mainFrame = { url: APP_URL };
  const webContents = { mainFrame };
  const window = { webContents, isDestroyed: () => false };
  return { window, webContents, mainFrame, event: { sender: webContents, senderFrame: mainFrame } };
}

describe("isTrustedSender", () => {
  it("admits the expected window's main frame on an allowed URL", () => {
    const { window, event } = setup();
    expect(isTrustedSender({ event, window, isAllowedUrl })).toBe(true);
  });

  it("refuses a subframe of the expected window", () => {
    const { window, webContents } = setup();
    const event = { sender: webContents, senderFrame: { url: APP_URL } };
    expect(isTrustedSender({ event, window, isAllowedUrl })).toBe(false);
  });

  it("refuses another window showing the same page", () => {
    const { window } = setup();
    expect(isTrustedSender({ event: setup().event, window, isAllowedUrl })).toBe(false);
  });

  it("refuses another sender even when it names the expected main frame", () => {
    const { window, mainFrame } = setup();
    expect(isTrustedSender({ event: { sender: {}, senderFrame: mainFrame }, window, isAllowedUrl })).toBe(false);
  });

  it("refuses a main frame that navigated to another URL", () => {
    const { window, event, mainFrame } = setup();
    mainFrame.url = "https://example.invalid/";
    expect(isTrustedSender({ event, window, isAllowedUrl })).toBe(false);
  });

  it.each([null, undefined])("refuses a %s frame, event or window", (absent) => {
    const { window, webContents, event } = setup();
    expect(isTrustedSender({ event: { sender: webContents, senderFrame: absent }, window, isAllowedUrl })).toBe(false);
    expect(isTrustedSender({ event: absent, window, isAllowedUrl })).toBe(false);
    expect(isTrustedSender({ event, window: absent, isAllowedUrl })).toBe(false);
  });

  it("refuses a destroyed window without reading its contents", () => {
    const { event } = setup();
    const window = { isDestroyed: () => true, get webContents(): never { throw new Error("Object has been destroyed"); } };
    expect(isTrustedSender({ event, window, isAllowedUrl })).toBe(false);
  });

  it("refuses when Electron throws for a disposed frame", () => {
    const { window, webContents } = setup();
    const event = { sender: webContents, get senderFrame(): never { throw new Error("Render frame was disposed"); } };
    expect(isTrustedSender({ event, window, isAllowedUrl })).toBe(false);
  });

  it("refuses a non-string URL without asking the host", () => {
    const frame = { url: 42 };
    const host = { mainFrame: frame };
    const predicate = vi.fn(() => true);
    expect(isTrustedSender({ event: { sender: host, senderFrame: frame }, window: { webContents: host }, isAllowedUrl: predicate })).toBe(false);
    expect(predicate).not.toHaveBeenCalled();
  });

  it("hands the host what a failed check threw", () => {
    const { window, event } = setup();
    const failure = new Error("bad URL");
    const observe = vi.fn();
    expect(isTrustedSender({ event, window, isAllowedUrl: () => { throw failure; } }, { observe })).toBe(false);
    expect(observe).toHaveBeenCalledExactlyOnceWith({ error: failure, step: "check an IPC sender" });
  });

  it("refuses when the URL check throws or answers anything but true", () => {
    const { window, event } = setup();
    expect(isTrustedSender({ event, window, isAllowedUrl: () => { throw new Error("bad URL"); } })).toBe(false);
    expect(isTrustedSender({ event, window, isAllowedUrl: (() => "yes") as unknown as () => boolean })).toBe(false);
  });
});
