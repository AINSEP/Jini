/**
 * @file Holds a window close until the host has saved, and a quit until windows and then services
 * have finished. Every wait has a deadline and every failure proceeds, so no hook can keep the app
 * open. Runs under plain node with fakes.
 */
import { createConsoleLogger } from "@jini-ai/core/primitives";

import { decideBeforeQuit, type QuitPhase } from "./quit-drain-gate.js";

const logger = createConsoleLogger({ prefix: "desktop" });

const DEFAULT_BEFORE_CLOSE_DEADLINE_MS = 10_000;
const DEFAULT_BEFORE_QUIT_DEADLINE_MS = 15_000;

type ShutdownWaitErrorCode = "before-close-timeout" | "before-close-failed" | "before-quit-timeout" | "before-quit-failed";

/** A wait that did not finish cleanly. The close or quit has proceeded regardless. */
class ShutdownWaitError extends Error {
  readonly code: ShutdownWaitErrorCode;
  constructor({ code, message }: { code: ShutdownWaitErrorCode; message: string }, { cause }: { cause?: unknown } = {}) {
    super(message, { cause });
    this.name = "ShutdownWaitError";
    this.code = code;
  }
}

/** The slice of a native window the waits touch. */
interface WaitableWindow {
  onClose(required: { listener: (event: { preventDefault(): void }) => void }): void;
  onClosed(required: { listener: () => void }): void;
  onCrashed(required: { listener: () => void }): void;
  isDestroyed(): boolean;
  isCrashed(): boolean;
  close(): void;
}

interface CloseQuitWaitsOptional {
  confirmClose?: ((required: { window: WaitableWindow }) => boolean) | undefined;
  confirmQuit?: (() => boolean) | undefined;
  /** Save what one window holds. The window stays open until this settles or the deadline passes. */
  beforeClose?: ((required: { window: WaitableWindow }) => Promise<void>) | undefined;
  /** Stop services and finish writes. Runs after every window's `beforeClose`. */
  beforeQuit?: (() => Promise<void>) | undefined;
  beforeCloseDeadlineMs?: number | undefined;
  beforeQuitDeadlineMs?: number | undefined;
  reportError?: ((required: { error: ShutdownWaitError }) => void) | undefined;
}

interface CloseQuitWaits {
  /** Hold this window's closes for `beforeClose`. A no-op without that hook. */
  watch(required: { window: WaitableWindow }): void;
  /** Bind to the app's `before-quit`. */
  onBeforeQuit(required: { event: { preventDefault(): void } }): void;
  /** An update install has begun: it closes windows before `before-quit`, so no close may be held. */
  onUpdateInstalling(): void;
}

interface WindowState {
  saving: Promise<void> | undefined;
  closing: boolean;
  /** Set once the window is saved: its next close passes. */
  released: boolean;
  /** Ends the running save wait when the window can no longer answer. */
  abandon: (() => void) | undefined;
}

interface Waits {
  required: { quit: () => void };
  options: CloseQuitWaitsOptional;
  windows: Map<WaitableWindow, WindowState>;
  phase: QuitPhase;
  installing: boolean;
}

function logFailure({ error }: { error: ShutdownWaitError }): void {
  logger.warn({ message: "A close or quit hook did not finish; continuing without it." }, { meta: { code: error.code }, error: error.cause });
}

/** Resolves when `work` settles, the deadline passes, or `abandon` is called. Never rejects. */
function boundedWait({ work, deadlineMs, hook, report }: {
  work: () => Promise<void>; deadlineMs: number; hook: "before-close" | "before-quit";
  report: (required: { error: ShutdownWaitError }) => void;
}): { done: Promise<void>; abandon: () => void } {
  let finish!: (error?: ShutdownWaitError) => void;
  const done = new Promise<void>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => finish(new ShutdownWaitError({ code: `${hook}-timeout`, message: `The ${hook} hook did not finish within ${deadlineMs} ms; continuing without it.` })), deadlineMs);
    finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
      if (error) report({ error });
    };
  });
  new Promise<void>((resolve) => resolve(work())).then(
    () => finish(),
    (cause: unknown) => finish(new ShutdownWaitError({ code: `${hook}-failed`, message: `The ${hook} hook failed; continuing without it.` }, { cause })),
  );
  return { done, abandon: () => finish() };
}

/** One save per window at a time: a close and a quit that overlap wait for the same one. */
function save({ waits, window, state }: { waits: Waits; window: WaitableWindow; state: WindowState }): Promise<void> {
  const { beforeClose, beforeCloseDeadlineMs, reportError } = waits.options;
  if (!beforeClose || window.isDestroyed() || window.isCrashed()) return Promise.resolve();
  if (state.saving) return state.saving;
  const wait = boundedWait({
    work: () => beforeClose({ window }), deadlineMs: beforeCloseDeadlineMs ?? DEFAULT_BEFORE_CLOSE_DEADLINE_MS,
    hook: "before-close", report: reportError ?? logFailure,
  });
  state.abandon = wait.abandon;
  state.saving = wait.done.then(() => { state.saving = undefined; state.abandon = undefined; });
  return state.saving;
}

function onClose({ waits, window, state, event }: { waits: Waits; window: WaitableWindow; state: WindowState; event: { preventDefault(): void } }): void {
  // Drained means saves and services are over, so a page that aborted the quit must not be held again.
  if (waits.installing || waits.phase === "drained" || window.isCrashed()) return;
  if (waits.phase === "draining") {
    // The quit owns the window saves and will release native closes once services stop.
    event.preventDefault();
    return;
  }
  if (state.released) {
    state.released = false;
    return;
  }
  event.preventDefault();
  if (state.closing || (waits.options.confirmClose && waits.options.confirmClose({ window }) !== true)) return;
  state.closing = true;
  void save({ waits, window, state }).then(() => {
    state.closing = false;
    if (waits.phase !== "idle" || window.isDestroyed()) return;
    state.released = true;
    window.close();
  });
}

function watch({ waits, window }: { waits: Waits; window: WaitableWindow }): void {
  if (!waits.options.beforeClose && !waits.options.confirmClose) return;
  const state: WindowState = { saving: undefined, closing: false, released: false, abandon: undefined };
  waits.windows.set(window, state);
  window.onClose({ listener: (event) => onClose({ waits, window, state, event }) });
  window.onCrashed({ listener: () => state.abandon?.() });
  window.onClosed({ listener: () => { waits.windows.delete(window); state.abandon?.(); } });
}

/** Windows first, then services, then the real quit. */
async function drain({ waits }: { waits: Waits }): Promise<void> {
  const { beforeQuit, beforeQuitDeadlineMs, reportError } = waits.options;
  if (!waits.installing) await Promise.all([...waits.windows].map(([window, state]) => save({ waits, window, state })));
  if (beforeQuit) {
    await boundedWait({
      work: beforeQuit, deadlineMs: beforeQuitDeadlineMs ?? DEFAULT_BEFORE_QUIT_DEADLINE_MS,
      hook: "before-quit", report: reportError ?? logFailure,
    }).done;
  }
  waits.phase = "drained";
  waits.required.quit();
}

function confirmedQuit(waits: Waits): boolean {
  if (waits.installing) return true;
  const { confirmQuit, confirmClose } = waits.options;
  if (confirmQuit) return confirmQuit() === true;
  if (!confirmClose) return true;
  for (const [window, state] of waits.windows) {
    if (state.closing || window.isDestroyed() || window.isCrashed()) continue;
    if (confirmClose({ window }) !== true) return false;
  }
  return true;
}

function nothingPending(waits: Waits): boolean {
  if (waits.options.beforeQuit) return false;
  if (waits.installing) return true;
  return !waits.options.confirmQuit && waits.windows.size === 0;
}

/** @complexity O(1) per close; O(n) open windows per quit. */
function createCloseQuitWaits(required: { quit: () => void }, optional: CloseQuitWaitsOptional = {}): CloseQuitWaits {
  const waits: Waits = { required, options: optional, windows: new Map(), phase: "idle", installing: false };
  return {
    watch: ({ window }) => watch({ waits, window }),
    onUpdateInstalling: () => { waits.installing = true; },
    onBeforeQuit({ event }) {
      const nothingToDrain = nothingPending(waits);
      const action = decideBeforeQuit({ phase: waits.phase, nothingToDrain });
      if (action === "proceed") return;
      event.preventDefault();
      if (action === "hold") return;
      if (!confirmedQuit(waits)) return;
      waits.phase = "draining";
      void drain({ waits });
    },
  };
}

export { createCloseQuitWaits, ShutdownWaitError, DEFAULT_BEFORE_CLOSE_DEADLINE_MS, DEFAULT_BEFORE_QUIT_DEADLINE_MS };
export type { CloseQuitWaits, CloseQuitWaitsOptional, ShutdownWaitErrorCode, WaitableWindow };
