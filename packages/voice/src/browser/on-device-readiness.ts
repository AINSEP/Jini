/**
 * @file Whether on-device recognition can run, and the one language-pack install shared by everyone
 * who needs it. Browsers report no download progress, so none is offered.
 */
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import type { VoiceReadiness, VoiceReadinessSource } from "../contracts/capture.js";
import type { TranscriptionAvailability } from "../contracts/speech-transcription.js";
import { browserRecognizer, type OnDeviceRequest, type PackStatus, type Recognizer } from "./web-speech-recognizer.js";

const logger = createConsoleLogger({ prefix: "[voice]" });
/** How often a download started elsewhere is looked at again, and for how long. */
const POLL_MS = 2_000;
const MAX_POLLS = 300;
const GESTURES = ["pointerdown", "keydown"] as const;

const STATES: Record<PackStatus, VoiceReadiness> = {
  available: { status: "ready" },
  downloadable: { status: "needs-download" },
  downloading: { status: "downloading" },
  unavailable: { status: "unsupported", reason: "browser-language-unavailable" },
};

/**
 * Chromium's headless shell crashes the page on `available()` or `install()`, which cannot be caught.
 * Full Chromium in headless mode says the same in its user agent, so it is treated alike.
 */
function crashesOnProbe(Constructor: Recognizer): boolean {
  return !Constructor.jiniFakeRecognizer && /HeadlessChrome/.test(globalThis.navigator?.userAgent ?? "");
}

/** The recognizer when it can be asked about on-device support, or why it cannot. */
function onDeviceRecognizer(allowHeadless: boolean): { recognizer: Recognizer } | { reason: string } {
  const Constructor = browserRecognizer();
  if (!Constructor) return { reason: "capture-unavailable" };
  const usable = (allowHeadless || !crashesOnProbe(Constructor))
    && typeof Constructor.available === "function" && "processLocally" in new Constructor();
  return usable ? { recognizer: Constructor } : { reason: "browser-on-device-unsupported" };
}

export interface OnDeviceReadiness extends VoiceReadinessSource {
  availability(): Promise<TranscriptionAvailability>;
  /** Joins the running install or starts one. The browser only accepts it during a user gesture. */
  install(): Promise<void>;
}

const UNAVAILABLE_REASONS: Partial<Record<VoiceReadiness["status"], string>> = {
  "needs-download": "browser-language-pack-required",
  failed: "browser-language-pack-required",
  downloading: "browser-language-pack-downloading",
};

export function createOnDeviceReadiness(
  { request }: { request: OnDeviceRequest },
  { allowHeadless = false }: { allowHeadless?: boolean } = {},
): OnDeviceReadiness {
  const listeners = new Set<(state: VoiceReadiness) => void>();
  let state: VoiceReadiness = { status: "checking" };
  let installing: Promise<void> | undefined;
  let polls = 0;
  let poll: ReturnType<typeof setTimeout> | undefined;

  function publish(next: VoiceReadiness): void {
    if (next.status === state.status && next.reason === state.reason) return;
    state = next;
    for (const listener of listeners) listener(state);
  }

  /** Someone else's download has no event, so it is looked at again while anyone listens. */
  function watchDownload(status: PackStatus): void {
    clearTimeout(poll);
    if (status !== "downloading") {
      polls = 0;
      return;
    }
    if (listeners.size === 0 || polls >= MAX_POLLS) return;
    polls += 1;
    poll = setTimeout(() => void refresh(), POLL_MS);
  }

  async function refresh(): Promise<void> {
    const found = onDeviceRecognizer(allowHeadless);
    if ("reason" in found) {
      publish({ status: "unsupported", reason: found.reason });
      return;
    }
    const status = await found.recognizer.available!(request);
    if (installing && status === "downloadable") {
      publish({ status: "downloading" });
      return;
    }
    // A failed install stays reported until something changes or it is tried again.
    if (state.status !== "failed" || status !== "downloadable") publish(STATES[status]);
    watchDownload(status);
  }

  async function settleInstall(accepted: Promise<boolean>): Promise<void> {
    try {
      const installed = await accepted;
      installing = undefined;
      publish(installed ? { status: "checking" } : { status: "failed", reason: "browser-language-pack-install-failed" });
      await refresh();
    } catch (error) {
      installing = undefined;
      // Refused for lack of a user gesture: still only waiting for one.
      const refused = error !== null && typeof error === "object" && "name" in error && error.name === "NotAllowedError";
      logger.warn({ message: "The speech language pack was not installed" }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
      publish(refused ? { status: "needs-download" } : { status: "failed", reason: "browser-language-pack-install-failed" });
    }
  }

  /** Calls the browser before any `await`, which would lose the user gesture. */
  function install(): Promise<void> {
    if (installing) return installing;
    const found = onDeviceRecognizer(allowHeadless);
    if ("reason" in found || !found.recognizer.install || state.status === "ready") return refresh();
    publish({ status: "downloading" });
    const accepted = (async () => found.recognizer.install!.call(found.recognizer, request))();
    installing = settleInstall(accepted);
    return installing;
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      void refresh().catch(error => logger.warn({ message: "Could not check the speech language pack" }, { meta: { failureClass: describeErrorForLog({ err: error }) } }));
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) clearTimeout(poll);
      };
    },
    async availability() {
      await refresh();
      if (state.status === "ready") return { available: true };
      // A failed install still needs the pack; why it failed is on the readiness state.
      return { available: false, reason: UNAVAILABLE_REASONS[state.status] ?? state.reason };
    },
    install,
  };
}

/**
 * Installs the pack on the first click or key press: a fresh browser refuses it at page load. It
 * keeps listening while the browser says it needed a gesture, and stops after any other outcome.
 */
export function installOnFirstGesture({ readiness }: { readiness: OnDeviceReadiness }): void {
  const page = globalThis.document;
  if (!page) return;
  const onGesture = () => {
    void readiness.install().then(() => {
      if (readiness.getState().status !== "needs-download") {
        for (const type of GESTURES) page.removeEventListener(type, onGesture, true);
      }
    }, error => logger.warn({ message: "Could not check the speech language pack" }, { meta: { failureClass: describeErrorForLog({ err: error }) } }));
  };
  for (const type of GESTURES) page.addEventListener(type, onGesture, true);
}
