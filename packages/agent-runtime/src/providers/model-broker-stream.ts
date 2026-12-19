import { parseSseRecord, type DecodedSseFrame } from '@jini-ai/core/primitives';
import { redactSecrets } from '@jini-ai/core/redaction';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { BrokerRefusal, publicRefusal } from './model-broker-errors.js';
import type { Lifetime } from './model-broker-lifetime.js';
import type { BrokerLimits, ProviderObservation, ProviderWire, TokenEvidence } from './model-broker-types.js';
import { validatedUsage } from './model-broker-observe.js';
import { emptyEvidence } from './model-broker-usage.js';

interface StreamInput {
  readonly body: AsyncIterable<Uint8Array>;
  readonly lifetime: Lifetime;
  readonly limits: BrokerLimits;
  readonly wire: ProviderWire;
  readonly requireUsageEvidence?: boolean | undefined;
  readonly secrets: readonly string[];
  complete(usage: TokenEvidence): Promise<void>;
}

/** Keep raw frame text for passthrough, but delegate its SSE field interpretation to core. */
function createFramer(maxChars: number) {
  let pending: string[] = [];
  let length = 0;
  let lineChars = 0;
  let startsWithCr = false;

  function append(text: string): void {
    if (text.length === 0) return;
    length += text.length;
    if (length > maxChars) throw new BrokerRefusal({ reason: 'limit' });
    pending.push(text);
  }

  function trackLine(text: string): void {
    if (lineChars === 0) startsWithCr = text[0] === '\r';
    lineChars += text.length;
  }

  function take(): string {
    const raw = pending.join('');
    pending = [];
    length = 0;
    return raw;
  }

  return {
    *push(text: string): Generator<string> {
      let start = 0;
      // Scan only new text. Re-scanning a growing partial line makes byte-split frames quadratic.
      for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n', start)) {
        trackLine(text.slice(start, end));
        append(text.slice(start, end + 1));
        const blank = lineChars === 0 || (lineChars === 1 && startsWithCr);
        lineChars = 0;
        start = end + 1;
        if (blank) yield take();
      }
      const tail = text.slice(start);
      trackLine(tail);
      append(tail);
    },
    end(): void {
      // An unterminated tail after a valid finish marker is still ambiguous, not clean EOF.
      if (length !== 0) throw new BrokerRefusal({ reason: 'stream' });
    },
  };
}

interface UpstreamRead {
  readonly iterator: AsyncIterator<Uint8Array>;
  readonly lifetime: Lifetime;
  readonly limits: BrokerLimits;
}

async function nextChunk({ iterator, lifetime, limits }: UpstreamRead): Promise<IteratorResult<Uint8Array>> {
  const timeout = setTimeout(() => lifetime.abort(new BrokerRefusal({ reason: 'idle' })), limits.idleTimeoutMs);
  try {
    return await lifetime.run(() => iterator.next());
  } finally {
    clearTimeout(timeout);
  }
}

async function* readFrames(input: UpstreamRead): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const framer = createFramer(input.limits.maxFrameChars);
  let total = 0;
  for (;;) {
    const next = await nextChunk(input);
    if (next.done) break;
    total += next.value.byteLength;
    if (total > input.limits.maxStreamBytes) throw new BrokerRefusal({ reason: 'limit' });
    yield* framer.push(decoder.decode(next.value, { stream: true }));
  }
  yield* framer.push(decoder.decode());
  framer.end();
}

function exactMask({ raw, secrets }: { raw: string; secrets: readonly string[] }): string {
  if (!secrets.some(secret => raw.includes(secret))) return raw;
  return redactSecrets({ input: raw }, { policy: 'exact-only', exactSecrets: secrets });
}

function maskFrame({ raw, frame, secrets }: { raw: string; frame: DecodedSseFrame; secrets: readonly string[] }): string {
  const safe = exactMask({ raw, secrets });
  if (frame.dataLines.length === 0) return safe;
  // Reuse the original interpretation unless masking produced a different wire record.
  // A redactable literal can touch field syntax, so validate what the client will actually parse.
  const data = safe === raw ? frame.data : parseSseRecord({ rawFrame: safe }).data;
  if (data === '[DONE]') return safe;
  // Validate redaction did not damage JSON; fail closed on an escape spelling the raw mask missed.
  const canonical = JSON.stringify(JSON.parse(data) as unknown);
  if (exactMask({ raw: canonical, secrets }) !== canonical) throw new BrokerRefusal({ reason: 'stream' });
  return safe;
}

interface StreamState {
  readonly frames: AsyncGenerator<string>;
  readonly observe: (frame: DecodedSseFrame) => ProviderObservation;
  observation: ProviderObservation;
  readonly held: string[];
  remainingBytes: number;
}

function forwardFrame({ state, raw, secrets }: { state: StreamState; raw: string; secrets: readonly string[] }): Uint8Array | undefined {
  const frame = parseSseRecord({ rawFrame: raw });
  state.observation = state.observe(frame);
  const safe = maskFrame({ raw, frame, secrets });
  const bytes = new TextEncoder().encode(safe);
  // A replacement can be longer than the secret it removes, so also cap downstream bytes.
  state.remainingBytes -= bytes.byteLength;
  if (state.remainingBytes < 0) throw new BrokerRefusal({ reason: 'limit' });
  if (!state.observation.finishing) return bytes;
  state.held.push(safe);
  return undefined;
}

async function pullStream({ state, input, controller }: {
  state: StreamState; input: StreamInput; controller: ReadableStreamDefaultController<Uint8Array>;
}): Promise<void> {
  const utf8 = new TextEncoder();
  for (;;) {
    const frame = await state.frames.next();
    if (frame.done) break;
    const safe = forwardFrame({ state, raw: frame.value, secrets: input.secrets });
    if (safe === undefined) continue;
    controller.enqueue(safe);
    return;
  }
  const usage = validatedUsage({ observation: state.observation, requireUsageEvidence: input.requireUsageEvidence });
  await input.complete(usage);
  input.lifetime.signal.throwIfAborted();
  controller.enqueue(utf8.encode(state.held.join('')));
  controller.close();
  input.lifetime.close();
}

function closeIterator(iterator: AsyncIterator<Uint8Array>): void {
  // Cancellation must not wait on arbitrary iterator cleanup. The real socket is already aborted.
  void orFallback({ work: () => iterator.return?.(), fallback: undefined, step: 'cancel-model-upstream' });
}

export function brokerStream(input: StreamInput): ReadableStream<Uint8Array> {
  const { lifetime, limits, body, wire } = input;
  const iterator = body[Symbol.asyncIterator]();
  const state: StreamState = {
    frames: readFrames({ iterator, lifetime, limits }), observe: wire.observe(),
    observation: { finishing: false, ended: false, usage: emptyEvidence }, held: [], remainingBytes: limits.maxStreamBytes,
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const abort = (): void => {
        closeIterator(iterator);
        // Release any held records even if the client never reads again.
        void orFallback({ work: () => state.frames.return(undefined), fallback: undefined, step: 'release-model-frames' });
        state.held.length = 0;
        controller.error(lifetime.signal.reason);
      };
      if (lifetime.signal.aborted) abort();
      else lifetime.signal.addEventListener('abort', abort, { once: true });
    },
    async pull(controller) {
      try {
        await pullStream({ state, input, controller });
      } catch (error) {
        lifetime.abort(publicRefusal({ error, fallback: 'stream' }));
      }
    },
    cancel() { lifetime.abort(new BrokerRefusal({ reason: 'disconnect' })); },
    // No eager read/prefetch. Downstream demand drives upstream consumption.
  }, { highWaterMark: 0 });
}
