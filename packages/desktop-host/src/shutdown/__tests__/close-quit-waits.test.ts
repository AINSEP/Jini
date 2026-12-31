import { describe, expect, it, vi } from "vitest";
import { createCloseQuitWaits, type WaitableWindow } from "../close-quit-waits.js";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function fakeWindow() {
  let close: ((event: { preventDefault(): void }) => void) | undefined;
  let closed: (() => void) | undefined;
  const state = { destroyed: false, crashed: false };
  const window: WaitableWindow = {
    onClose: ({ listener }) => { close = listener; },
    onClosed: ({ listener }) => { closed = listener; },
    onCrashed: () => {},
    isDestroyed: () => state.destroyed,
    isCrashed: () => state.crashed,
    close: () => {
      let held = false;
      close?.({ preventDefault: () => { held = true; } });
      if (held) return;
      state.destroyed = true;
      closed?.();
    },
  };
  return { window, state };
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

describe("createCloseQuitWaits", () => {
  it("keeps the window open until the save finishes and saves once for repeated closes", async () => {
    const saved = gate();
    const beforeClose = vi.fn(() => saved.promise);
    const waits = createCloseQuitWaits({ quit: () => {} }, { beforeClose });
    const { window, state } = fakeWindow();
    waits.watch({ window });

    window.close();
    window.close();
    await tick();
    expect(state.destroyed).toBe(false);
    saved.release();
    await tick();

    expect(state.destroyed).toBe(true);
    expect(beforeClose).toHaveBeenCalledTimes(1);
  });

  it("waits for windows, then services, dropping a second quit meanwhile", async () => {
    const saved = gate();
    const stopped = gate();
    const order: string[] = [];
    const quit = vi.fn();
    const waits = createCloseQuitWaits({ quit }, {
      beforeClose: () => saved.promise.then(() => { order.push("window"); }),
      beforeQuit: () => { order.push("services"); return stopped.promise; },
    });
    waits.watch(fakeWindow());
    const preventDefault = vi.fn();

    waits.onBeforeQuit({ event: { preventDefault } });
    waits.onBeforeQuit({ event: { preventDefault } });
    expect(preventDefault).toHaveBeenCalledTimes(2);
    saved.release();
    await tick();
    expect(quit).not.toHaveBeenCalled();
    stopped.release();
    await tick();

    expect(order).toEqual(["window", "services"]);
    expect(quit).toHaveBeenCalledTimes(1);
    waits.onBeforeQuit({ event: { preventDefault } });
    expect(preventDefault).toHaveBeenCalledTimes(2);
  });

  it("holds a native close during service shutdown without saving again", async () => {
    const stopped = gate();
    const beforeClose = vi.fn(async () => {});
    const beforeQuit = vi.fn(() => stopped.promise);
    const { window, state } = fakeWindow();
    const waits = createCloseQuitWaits({ quit: () => window.close() }, { beforeClose, beforeQuit });
    waits.watch({ window });

    waits.onBeforeQuit({ event: { preventDefault: () => {} } });
    await tick();
    expect(beforeQuit).toHaveBeenCalledOnce();
    window.close();
    await tick();
    expect(state.destroyed).toBe(false);
    expect(beforeClose).toHaveBeenCalledOnce();

    stopped.release();
    await tick();
    expect(state.destroyed).toBe(true);
  });

  it("holds no close after a drain whose quit was aborted", async () => {
    const quit = vi.fn();
    const beforeClose = vi.fn(async () => {});
    const waits = createCloseQuitWaits({ quit }, { beforeClose });
    const { window, state } = fakeWindow();
    waits.watch({ window });
    waits.onBeforeQuit({ event: { preventDefault: () => {} } });
    await vi.waitFor(() => expect(quit).toHaveBeenCalled());
    // The page aborted that quit, so the window is still open when the person quits again.
    const preventDefault = vi.fn();
    waits.onBeforeQuit({ event: { preventDefault } });
    window.close();

    expect(preventDefault).not.toHaveBeenCalled();
    expect(state.destroyed).toBe(true);
    expect(beforeClose).toHaveBeenCalledTimes(1);
  });

  it("proceeds and reports a code when a hook fails or overruns", async () => {
    const codes: string[] = [];
    const quit = vi.fn();
    const waits = createCloseQuitWaits({ quit }, {
      beforeClose: () => Promise.reject(new Error("disk full")),
      beforeQuit: () => new Promise<void>(() => {}),
      beforeQuitDeadlineMs: 5,
      reportError: ({ error }) => { codes.push(error.code); },
    });
    waits.watch(fakeWindow());

    waits.onBeforeQuit({ event: { preventDefault: () => {} } });
    await vi.waitFor(() => expect(quit).toHaveBeenCalled());

    expect(codes).toEqual(["before-close-failed", "before-quit-timeout"]);
  });

  it("holds no close for an update install or a crashed window", () => {
    const beforeClose = vi.fn(async () => {});
    const waits = createCloseQuitWaits({ quit: () => {} }, { beforeClose });
    const crashed = fakeWindow();
    const updating = fakeWindow();
    waits.watch(crashed);
    waits.watch(updating);

    crashed.state.crashed = true;
    crashed.window.close();
    waits.onUpdateInstalling();
    updating.window.close();

    expect(crashed.state.destroyed).toBe(true);
    expect(updating.state.destroyed).toBe(true);
    expect(beforeClose).not.toHaveBeenCalled();
  });
});

it("asks before saving or draining and lets a cancelled quit be retried", async () => {
  const order: string[] = [];
  const { window } = fakeWindow();
  let allow = false;
  const waits = createCloseQuitWaits({ quit: () => { order.push("quit"); } }, {
    confirmClose: () => { order.push("close?"); return false; },
    confirmQuit: () => { order.push("quit?"); return allow; },
    beforeClose: async () => { order.push("save"); },
    beforeQuit: async () => { order.push("stop"); },
  });
  waits.watch({ window });
  const event = { preventDefault: vi.fn() };
  window.close();
  waits.onBeforeQuit({ event });
  await tick();
  expect(order).toEqual(["close?", "quit?"]);
  allow = true;
  waits.onBeforeQuit({ event });
  waits.onBeforeQuit({ event });
  await tick();
  expect(order).toEqual(["close?", "quit?", "quit?", "save", "stop", "quit"]);
  expect(event.preventDefault).toHaveBeenCalledTimes(3);
});

it("honors individual close decisions when no global quit prompt is supplied", async () => {
  const quit = vi.fn();
  const beforeClose = vi.fn(async () => {});
  const first = fakeWindow();
  const second = fakeWindow();
  const waits = createCloseQuitWaits({ quit }, {
    beforeClose, confirmClose: ({ window }) => window === first.window,
  });
  waits.watch(first);
  waits.watch(second);
  waits.onBeforeQuit({ event: { preventDefault: vi.fn() } });
  await tick();
  expect(beforeClose).not.toHaveBeenCalled();
  expect(quit).not.toHaveBeenCalled();
});

it("requires a synchronous true from installed prompts", async () => {
  const quit = vi.fn();
  const confirm = vi.fn<() => boolean>();
  const waits = createCloseQuitWaits({ quit }, { confirmClose: confirm, confirmQuit: confirm });
  const { window, state } = fakeWindow();
  waits.watch({ window });
  window.close();
  waits.onBeforeQuit({ event: { preventDefault: vi.fn() } });
  await tick();
  expect(state.destroyed).toBe(false);
  expect(quit).not.toHaveBeenCalled();
});
