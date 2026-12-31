/**
 * @file A speech recognizer an agent or test installs into a running page, so voice input can be
 * driven with no microphone and no person. It replaces `SpeechRecognition` and
 * `webkitSpeechRecognition`; nothing is recorded or sent anywhere. Imported only from
 * `@jini-ai/voice/testing`; no production entry reaches it.
 *
 * Settings live on `window.__fakeSpeech` and are read at each `start()`.
 */

export interface FakeSpeechSettings {
  /** What is "heard": a sentence, or a list of words. */
  words?: string | readonly string[];
  /** The wait before each word after the start. */
  wordMs?: number;
  /** How long recognition takes to start. */
  startMs?: number;
  /** A Web Speech error code to fail with instead of starting. */
  error?: string | null;
}

/**
 * Installs the fake and returns its uninstall, which restores what was there before. Installing
 * twice returns the first uninstall.
 *
 * Its source text is also the init script, so it must not use anything declared outside itself.
 */
export function installFakeSpeechRecognition(): () => void {
  const page = window as unknown as Record<string, unknown>;
  if (page.__fakeSpeechUninstall) return page.__fakeSpeechUninstall as () => void;
  page.__fakeSpeech ??= { words: "", wordMs: 250, startMs: 100, error: null };

  class FakeSpeechRecognition extends EventTarget {
    static available() { return Promise.resolve("available"); }
    static install() { return Promise.resolve(true); }
    lang = "";
    continuous = false;
    interimResults = false;
    processLocally = false;
    #timers: ReturnType<typeof setTimeout>[] = [];
    #heard = "";
    #running = false;

    #emit(type: string, fields: Record<string, unknown> = {}) {
      const event = Object.assign(new Event(type), fields);
      const handler = (this as unknown as Record<string, unknown>)[`on${type}`];
      if (typeof handler === "function") handler.call(this, event);
      this.dispatchEvent(event);
    }
    #result(isFinal: boolean) {
      this.#emit("result", { resultIndex: 0, results: [{ isFinal, length: 1, 0: { transcript: this.#heard } }] });
    }
    #later(ms: number, run: () => void) { this.#timers.push(setTimeout(run, ms)); }
    #end() {
      this.#clear();
      this.#running = false;
      this.#emit("end");
    }
    #clear() {
      for (const timer of this.#timers) clearTimeout(timer);
      this.#timers = [];
    }

    start() {
      if (this.#running) throw new DOMException("Recognition has already started.", "InvalidStateError");
      const { words = "", wordMs = 250, startMs = 100, error = null } = page.__fakeSpeech as FakeSpeechSettings;
      const list = typeof words === "string" ? words.split(/\s+/).filter(Boolean) : [...words];
      this.#running = true;
      this.#heard = "";
      this.#later(startMs, () => {
        if (error) {
          this.#emit("error", { error });
          this.#end();
          return;
        }
        this.#emit("start");
        this.#say(list, wordMs);
      });
    }
    /** One partial result per word, each holding all the words so far. */
    #say(list: string[], wordMs: number) {
      list.forEach((_word, index) => this.#later(wordMs * (index + 1), () => {
        this.#heard = list.slice(0, index + 1).join(" ");
        this.#result(false);
      }));
    }
    stop() {
      if (!this.#running) return;
      this.#clear();
      this.#later(50, () => {
        if (this.#heard) this.#result(true);
        this.#end();
      });
    }
    abort() {
      this.#clear();
      this.#running = false;
    }
  }

  const names = ["SpeechRecognition", "webkitSpeechRecognition"];
  const originals = names.map((name) => Object.getOwnPropertyDescriptor(page, name));
  for (const name of names) Object.defineProperty(page, name, { value: FakeSpeechRecognition, configurable: true, writable: true });
  const uninstall = () => {
    names.forEach((name, index) => {
      const original = originals[index];
      if (original) Object.defineProperty(page, name, original);
      else delete page[name];
    });
    delete page.__fakeSpeechUninstall;
  };
  page.__fakeSpeechUninstall = uninstall;
  return uninstall;
}

/** The installer as script text, for a browser init script or a page evaluate. */
export const FAKE_SPEECH_RECOGNITION_SCRIPT: string = `(${installFakeSpeechRecognition.toString()})();`;
