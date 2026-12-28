/**
 * @file Text to speech with the browser's on-device voices only. Voices the browser renders on a
 * server (`localService === false`) are never listed or used, so spoken text stays on the machine.
 */

export interface LocalSpeechVoice {
  /** The browser's `voiceURI`, stable enough to persist as a preference. */
  id: string;
  label: string;
  language: string;
  isDefault: boolean;
}

export interface SpeakOptions {
  /** A {@link LocalSpeechVoice.id}. Omitted: a local voice matching the browser language when available. */
  voiceId?: string | undefined;
  rate?: number | undefined;
  /** Aborting stops playback and rejects with the signal's reason. */
  signal?: AbortSignal | undefined;
}

export interface BrowserSpeechSynthesis {
  isAvailable(): boolean;
  /** Empty until the browser has loaded its voice list, see {@link onVoicesChanged}. */
  voices(): LocalSpeechVoice[];
  /** Returns the unsubscribe function. */
  onVoicesChanged(listener: () => void): () => void;
  speak(required: { text: string }, options?: SpeakOptions): Promise<void>;
}

const FAILURES = {
  "speech-unavailable": "This browser does not support speech playback.",
  "voice-unavailable": "That on-device voice is not available in this browser.",
  "playback-failed": "The browser could not play this speech",
} as const;

export class SpeechPlaybackError extends Error {
  constructor(readonly code: keyof typeof FAILURES, detail?: string) {
    super(detail === undefined ? FAILURES[code] : `${FAILURES[code]} (${detail}).`);
    this.name = "SpeechPlaybackError";
  }
}

// Some engines silently stop part-way through a long utterance, so text is queued in pieces.
const CHUNKS = /.{1,240}(?:\s|$)|.{1,240}/gsu;

function engine(): SpeechSynthesis | undefined {
  return typeof globalThis.SpeechSynthesisUtterance === "function" ? globalThis.speechSynthesis : undefined;
}

function localVoices(): SpeechSynthesisVoice[] {
  return engine()?.getVoices().filter(voice => voice.localService) ?? [];
}

function defaultVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  const language = globalThis.navigator?.language?.toLowerCase();
  if (language) {
    const exact = voices.filter(voice => voice.lang.toLowerCase() === language);
    const primary = language.split('-')[0];
    const related = voices.filter(voice => voice.lang.toLowerCase().split('-')[0] === primary);
    const matching = exact.length > 0 ? exact : related;
    if (matching.length > 0) return matching.find(voice => voice.default) ?? matching[0];
  }
  return voices.find(voice => voice.default) ?? voices[0];
}

/** A {@link LocalSpeechVoice.id}. Omitted: the default local voice. That default matches the
 * browser language when a local voice does. */
function chosenVoice(voiceId: string | undefined): SpeechSynthesisVoice {
  const voices = localVoices();
  const voice = voiceId === undefined
    ? defaultVoice(voices)
    : voices.find(candidate => candidate.voiceURI === voiceId);
  // Speaking without an explicit local voice could hand the text to a server voice.
  if (!voice) throw new SpeechPlaybackError("voice-unavailable");
  return voice;
}

function speakChunk(synthesis: SpeechSynthesis, utterance: SpeechSynthesisUtterance, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      settle(() => reject(signal?.reason));
      synthesis.cancel();
    };
    const settle = (done: () => void) => {
      signal?.removeEventListener("abort", abort);
      utterance.onend = utterance.onerror = null;
      done();
    };
    utterance.onend = () => settle(resolve);
    utterance.onerror = ({ error }) => settle(() => reject(new SpeechPlaybackError("playback-failed", error)));
    signal?.addEventListener("abort", abort, { once: true });
    try {
      synthesis.speak(utterance);
    } catch (error) {
      settle(() => reject(error));
    }
  });
}

async function speak({ text }: { text: string }, { voiceId, rate, signal }: SpeakOptions = {}): Promise<void> {
  const synthesis = engine();
  if (!synthesis) throw new SpeechPlaybackError("speech-unavailable");
  signal?.throwIfAborted();
  const voice = chosenVoice(voiceId);
  for (const chunk of text.match(CHUNKS) ?? []) {
    signal?.throwIfAborted();
    const utterance = new SpeechSynthesisUtterance(chunk);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    if (rate !== undefined) utterance.rate = rate;
    await speakChunk(synthesis, utterance, signal);
  }
}

/**
 * Browser speech playback restricted to local voices. The browser keeps one playback queue per
 * page, so aborting one call also drops speech that other code queued.
 */
export function createBrowserSpeechSynthesis(): BrowserSpeechSynthesis {
  return {
    isAvailable: () => engine() !== undefined,
    voices: () => localVoices().map(voice => ({ id: voice.voiceURI, label: voice.name, language: voice.lang, isDefault: voice.default })),
    onVoicesChanged(listener) {
      const synthesis = engine();
      synthesis?.addEventListener("voiceschanged", listener);
      return () => synthesis?.removeEventListener("voiceschanged", listener);
    },
    speak,
  };
}
