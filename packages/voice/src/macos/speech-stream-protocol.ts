/**
 * @file The framed protocol of `speech-helper stream <locale> <sample-rate>`, shared with
 * `speech-helper.swift`.
 *
 * **stdin** is a sequence of frames: one type byte, a little-endian uint32 payload length, then
 * the payload.
 * - `A` audio: mono float32 little-endian PCM at the rate given on the command line.
 * - `E` end of audio, empty payload. The helper then answers with `final` or `error` and exits.
 * - Closing stdin without `E` discards the recording and the helper exits. A parent that quits or
 *   crashes closes the pipe, so no helper is left behind.
 *
 * **stdout** is one JSON object per line, flushed as written:
 * - `{"type":"ready"}` once, when recognition can accept audio. Nothing is written before it.
 * - `{"type":"partial","text":…}` all the words so far; replaces the previous partial.
 * - `{"type":"final","text":…,"elapsedMs":…}` the authoritative transcript.
 * - `{"type":"error","error":…}` the same reason codes as `transcribe`.
 *
 * A helper built from an earlier release does not know `stream`: it prints one line that is not
 * `ready` and exits, which reads here as "live recognition is not available".
 */

const AUDIO_FRAME = 0x41;
const END_FRAME = 0x45;
const HEADER_BYTES = 5;
const MAX_LINE_CHARS = 1_000_000;

export type HelperStreamMessage =
  | { type: "ready" }
  | { type: "partial"; text: string }
  | { type: "final"; text: string; elapsedMs: number }
  | { type: "error"; error: string };

function frame(type: number, payload: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(HEADER_BYTES + payload.length);
  bytes[0] = type;
  new DataView(bytes.buffer).setUint32(1, payload.length, true);
  bytes.set(payload, HEADER_BYTES);
  return bytes;
}

export function audioFrame(samples: Float32Array): Uint8Array {
  const payload = new Uint8Array(samples.length * 4);
  const view = new DataView(payload.buffer);
  samples.forEach((sample, index) => view.setFloat32(index * 4, sample, true));
  return frame(AUDIO_FRAME, payload);
}

export function endFrame(): Uint8Array {
  return frame(END_FRAME, new Uint8Array(0));
}

type Fields = Record<string, unknown>;

const READERS: Readonly<Record<string, (fields: Fields) => HelperStreamMessage | undefined>> = {
  ready: () => ({ type: "ready" }),
  partial: ({ text }) => typeof text === "string" ? { type: "partial", text } : undefined,
  final: ({ text, elapsedMs }) => typeof text === "string" && Number.isFinite(elapsedMs)
    ? { type: "final", text, elapsedMs: elapsedMs as number } : undefined,
  error: ({ error }) => typeof error === "string" ? { type: "error", error } : undefined,
};

function readLine(line: string): HelperStreamMessage | undefined {
  let fields: unknown;
  try {
    fields = JSON.parse(line);
  } catch {
    // A line that is not JSON is a broken helper; the caller ends the stream.
    return undefined;
  }
  if (fields === null || typeof fields !== "object") return undefined;
  const { type } = fields as Fields;
  return typeof type === "string" && Object.hasOwn(READERS, type) ? READERS[type]!(fields as Fields) : undefined;
}

/** Splits decoded stdout into messages. `undefined` is delivered for anything outside the protocol. */
export function createMessageReader(deliver: (message: HelperStreamMessage | undefined) => void): (chunk: string) => void {
  let rest = "";
  return (chunk) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop()!;
    if (rest.length > MAX_LINE_CHARS) {
      rest = "";
      deliver(undefined);
    }
    for (const line of lines) if (line.trim() !== "") deliver(readLine(line));
  };
}
