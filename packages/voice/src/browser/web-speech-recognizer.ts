/** @file The parts of the Web Speech API used here, which no DOM type covers yet. */

export interface RecognitionResult {
  readonly isFinal: boolean;
  readonly 0?: { readonly transcript: string };
}

export interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult: ((event: { results: ArrayLike<RecognitionResult> }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export interface OnDeviceRequest { langs: string[]; processLocally: true }
export type PackStatus = "available" | "downloadable" | "downloading" | "unavailable";
export type Recognizer = (new () => BrowserSpeechRecognition) & {
  available?: (request: OnDeviceRequest) => Promise<PackStatus>;
  install?: (request: OnDeviceRequest) => Promise<boolean>;
  /** Set by the recognizer from `@jini-ai/voice/testing`, which is safe in any browser. */
  jiniFakeRecognizer?: boolean;
};

export function browserRecognizer(): Recognizer | undefined {
  const browser = globalThis as typeof globalThis & {
    SpeechRecognition?: Recognizer;
    webkitSpeechRecognition?: Recognizer;
  };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}
