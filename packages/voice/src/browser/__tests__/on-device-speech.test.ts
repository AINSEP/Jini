// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOnDeviceWebSpeechVoiceSource } from "../index.js";
import { installFakeSpeechRecognition } from "../../testing/fake-speech-recognition.js";

/** A browser whose pack status and install outcome the test controls. */
function installBrowser({ status = "downloadable" }: { status?: string } = {}) {
  const browser = {
    status,
    instances: [] as Array<{ onerror: (event: { error: string }) => void; onstart: () => void }>,
    available: vi.fn(async () => browser.status),
    install: vi.fn(async () => { browser.status = "available"; return true; }),
  };
  class Recognition {
    static available = () => browser.available();
    static install = () => browser.install();
    processLocally = false;
    lang = ""; continuous = false; interimResults = false;
    onstart = () => {}; onend = () => {}; onerror = (_event: { error: string }) => {}; onresult = () => {};
    start = vi.fn(); stop = vi.fn(); abort = vi.fn();
    constructor() { browser.instances.push(this); }
  }
  vi.stubGlobal("SpeechRecognition", Recognition);
  return browser;
}

const click = () => document.dispatchEvent(new Event("pointerdown", { bubbles: true }));
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

beforeEach(() => vi.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("a missing language pack", () => {
  it.each([
    ["downloadable", "browser-language-pack-required"],
    ["downloading", "browser-language-pack-downloading"],
    ["unavailable", "browser-language-unavailable"],
  ])("explains language-not-supported when the pack is %s", async (status, code) => {
    const browser = installBrowser({ status });
    const capture = createOnDeviceWebSpeechVoiceSource({ autoInstall: false }).createCapture();
    const starting = expect(capture.start()).rejects.toMatchObject({ code });
    browser.instances.at(-1)!.onerror({ error: "language-not-supported" });
    await starting;
  });
});

describe("readiness", () => {
  it("installs on the first gesture, not before, and tells subscribers", async () => {
    const browser = installBrowser();
    const source = createOnDeviceWebSpeechVoiceSource();
    const seen: string[] = [];
    source.readiness.subscribe(state => seen.push(state.status));
    await settle();
    expect(browser.install).not.toHaveBeenCalled();
    click();
    expect(browser.install).toHaveBeenCalledTimes(1);
    await settle();
    click();
    document.dispatchEvent(new Event("keydown"));
    expect(browser.install).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(["needs-download", "downloading", "checking", "ready"]);
    expect(source.readiness.getState()).toEqual({ status: "ready" });
  });

  it("does not install by itself when the host turns that off", async () => {
    const browser = installBrowser();
    createOnDeviceWebSpeechVoiceSource({ autoInstall: false });
    click();
    await settle();
    expect(browser.install).not.toHaveBeenCalled();
  });

  it("shares one install and reports it as downloading meanwhile", async () => {
    const browser = installBrowser();
    let done!: (value: boolean) => void;
    browser.install.mockImplementation(() => new Promise<boolean>(resolve => { done = resolve; }));
    const source = createOnDeviceWebSpeechVoiceSource({ autoInstall: false });
    const first = source.prepare();
    const second = source.prepare();
    await settle();
    await expect(source.isAvailable()).resolves.toEqual({ available: false, reason: "browser-language-pack-downloading" });
    browser.status = "available";
    done(true);
    await expect(first).resolves.toEqual({ available: true });
    await second;
    expect(browser.install).toHaveBeenCalledTimes(1);
  });

  it("keeps a failed install visible and lets it be tried again", async () => {
    const browser = installBrowser();
    browser.install.mockResolvedValueOnce(false);
    const source = createOnDeviceWebSpeechVoiceSource({ autoInstall: false });
    await expect(source.prepare()).resolves.toEqual({ available: false, reason: "browser-language-pack-required" });
    expect(source.readiness.getState()).toEqual({ status: "failed", reason: "browser-language-pack-install-failed" });
    await expect(source.prepare()).resolves.toEqual({ available: true });
  });

  it("waits for another gesture when the browser wanted one", async () => {
    const browser = installBrowser();
    browser.install.mockRejectedValueOnce(new DOMException("gesture", "NotAllowedError"));
    const source = createOnDeviceWebSpeechVoiceSource();
    click();
    await settle();
    expect(source.readiness.getState().status).toBe("needs-download");
    click();
    await settle();
    expect(browser.install).toHaveBeenCalledTimes(2);
    expect(source.readiness.getState().status).toBe("ready");
  });

  it("reports any other install error as failed", async () => {
    const browser = installBrowser();
    browser.install.mockRejectedValueOnce(new Error("disk"));
    const source = createOnDeviceWebSpeechVoiceSource({ autoInstall: false });
    await source.prepare();
    expect(source.readiness.getState().status).toBe("failed");
  });

  it("looks again while another download runs and someone listens", async () => {
    vi.useFakeTimers();
    const browser = installBrowser({ status: "downloading" });
    const source = createOnDeviceWebSpeechVoiceSource({ autoInstall: false });
    const seen: string[] = [];
    const unsubscribe = source.readiness.subscribe(state => seen.push(state.status));
    await vi.advanceTimersByTimeAsync(0);
    browser.status = "available";
    await vi.advanceTimersByTimeAsync(2_000);
    expect(seen).toEqual(["downloading", "ready"]);
    unsubscribe();
  });
});

describe("headless Chromium", () => {
  beforeEach(() => vi.stubGlobal("navigator", { language: "en-US", userAgent: "Mozilla/5.0 HeadlessChrome/150.0" }));

  it("reports unsupported without calling the calls that crash it", async () => {
    const browser = installBrowser();
    const source = createOnDeviceWebSpeechVoiceSource();
    await expect(source.isAvailable()).resolves.toEqual({ available: false, reason: "browser-on-device-unsupported" });
    click();
    await source.prepare();
    expect(browser.available).not.toHaveBeenCalled();
    expect(browser.install).not.toHaveBeenCalled();
  });

  it("lets a test opt in", async () => {
    installBrowser({ status: "available" });
    await expect(createOnDeviceWebSpeechVoiceSource({ allowHeadless: true }).isAvailable()).resolves.toEqual({ available: true });
  });

  it("keeps the fake recognizer working", async () => {
    const uninstall = installFakeSpeechRecognition();
    try {
      await expect(createOnDeviceWebSpeechVoiceSource().isAvailable()).resolves.toEqual({ available: true });
    } finally {
      uninstall();
    }
  });
});
