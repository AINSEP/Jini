// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import { subscribeToSettingsChanges } from "../settings-events.js";
import type { BrowserStreamPorts } from "../../shell/lib/browser-stream.js";
import { createStreamActivity } from "../../shell/lib/stream-activity.js";

type FeedListener = ((event: MessageEvent) => unknown) | EventListenerObject;

/** Typed EventSource fake: records listeners the way the native source does and replays frames to them. */
class FeedSource {
  readyState = 1;
  private readonly listeners = new Map<string, FeedListener[]>();

  addEventListener(type: string, listener: FeedListener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close() { this.readyState = 2; }

  emit(type: string, init: MessageEventInit<string> = {}) {
    const event = new MessageEvent(type, init);
    for (const listener of this.listeners.get(type) ?? []) {
      if (typeof listener === "function") listener(event);
      else listener.handleEvent(event);
    }
  }

  settings(data: string, lastEventId = "") {
    this.emit("settings-changed", { data, lastEventId });
  }
}

function subscribe(open: Parameters<typeof subscribeToSettingsChanges>[0]["open"], { reporter, schedule }: {
  reporter?: Pick<ErrorReporter, "record">; schedule?: BrowserStreamPorts["schedule"];
} = {}) {
  const page = new EventTarget();
  const visibility = Object.assign(new EventTarget(), { visibilityState: "visible" as const });
  const ports: BrowserStreamPorts = {
    visibility, page, now: () => 0,
    schedule: schedule ?? (() => { throw new Error("Visible streams must not schedule an idle timer"); }),
    orFallbackSync: ({ work }) => work(),
  };
  const publishSettings = vi.fn();
  const warn = vi.fn();
  const urlFor = vi.fn(({ cursor }: { cursor: string }) => "/settings/feed?after=" + cursor);
  const stop = subscribeToSettingsChanges({
    workspaceId: "workspace-9", principalId: "owner-2", open, ports,
    activity: createStreamActivity(), urlFor, publishSettings, warn,
  }, reporter ? { reporter } : {});
  return { stop, page, publishSettings, warn, urlFor };
}

it("refreshes scoped settings, falls back for unexpected frames, and catches up on re-open", () => {
  const source = new FeedSource();
  const { stop, publishSettings } = subscribe(() => source);
  try {
    source.emit("open");
    expect(publishSettings.mock.calls).toEqual([]);

    source.settings('{"namespaces":["appearance","identity"]}', "73");
    source.settings('{"namespaces":"appearance"}');
    source.settings("not-json");
    source.emit("open");
    expect(publishSettings.mock.calls).toEqual([[["appearance", "identity"]], [undefined], [], []]);
  } finally {
    stop();
  }
  expect(source.readyState).toBe(2);
  source.settings('{"namespaces":["late"]}');
  expect(publishSettings.mock.calls).toHaveLength(4);
});

it("resumes from the last event id across pagehide and refreshes on the new connection's first open", () => {
  const first = new FeedSource();
  const second = new FeedSource();
  const open = vi.fn((url: string) => {
    if (url === "/settings/feed?after=") return first;
    if (url === "/settings/feed?after=73") return second;
    throw new Error(`Unexpected feed URL: ${url}`);
  });
  const { stop, page, publishSettings, urlFor } = subscribe(open);
  try {
    first.settings('{"namespaces":["appearance"]}', "73");
    first.settings('{"namespaces":["identity"]}');
    page.dispatchEvent(new Event("pagehide"));
    expect(first.readyState).toBe(2);
    page.dispatchEvent(new Event("pageshow"));
    second.emit("open");
    expect(urlFor.mock.calls).toEqual([
      [{ workspaceId: "workspace-9", cursor: "", supplementalRevision: "" }],
      [{ workspaceId: "workspace-9", cursor: "73", supplementalRevision: "" }],
    ]);
    expect(open.mock.calls).toEqual([["/settings/feed?after="], ["/settings/feed?after=73"]]);
    expect(publishSettings.mock.calls).toEqual([[["appearance"]], [["identity"]], []]);
  } finally {
    stop();
  }
});

it("reports construction failure and attaches normally when the page returns", () => {
  const error = new Error("EventSource unavailable");
  const source = new FeedSource();
  const open = vi.fn(() => source).mockImplementationOnce(() => { throw error; });
  const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
  const { stop, page, warn, publishSettings } = subscribe(open, { reporter });
  try {
    expect(warn.mock.calls).toEqual([["[admin] Could not start the settings change feed. (error ERR-1111-1111-1111-0001)"]]);
    expect(reports).toHaveLength(1);
    page.dispatchEvent(new Event("pagehide"));
    page.dispatchEvent(new Event("pageshow"));
    source.emit("open");
    expect(publishSettings.mock.calls).toEqual([]);
    source.emit("error");
    expect(warn.mock.calls).toEqual([["[admin] Could not start the settings change feed. (error ERR-1111-1111-1111-0001)"]]);
    source.readyState = 2;
    source.emit("error");
    expect(warn.mock.calls).toEqual([
      ["[admin] Could not start the settings change feed. (error ERR-1111-1111-1111-0001)"],
      ["[admin] settings change feed closed by the server; no further updates on this connection"],
    ]);
  } finally {
    stop();
  }
});

it("reloads after a reconnect only when the server does not say it replays from the cursor", () => {
  const source = new FeedSource();
  const held: Array<() => void> = [];
  const { stop, publishSettings } = subscribe(() => source, { schedule: ({ work }) => { held.push(work); return () => {}; } });
  const reconnect = (replayed: boolean) => {
    source.emit("open");
    source.emit("settings-resume", { data: JSON.stringify({ replayed }), lastEventId: "12" });
  };
  try {
    reconnect(false);
    reconnect(true);
    expect(publishSettings.mock.calls).toEqual([]);

    reconnect(true);
    source.settings('{"namespaces":["identity"]}', "15");
    expect(publishSettings.mock.calls).toEqual([[["identity"]]]);

    reconnect(false);
    expect(publishSettings.mock.calls).toEqual([[["identity"]], []]);

    source.emit("open");
    held.at(-1)?.();
    expect(publishSettings.mock.calls).toEqual([[["identity"]], [], []]);
  } finally {
    stop();
  }
});
