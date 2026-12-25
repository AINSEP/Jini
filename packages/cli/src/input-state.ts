/** Node does not replay end or close for a reader attached after completion. */
export function inputEnded(input: Pick<NodeJS.ReadableStream, 'once'>): boolean {
  if ('readableEnded' in input && input.readableEnded === true) return true;
  if (!('closed' in input && input.closed === true)) return false;
  if ('errored' in input && input.errored != null) {
    // destroy(error) can set closed before dispatching the error on the next tick.
    if ('off' in input && typeof input.off === 'function') {
      const pending = (): void => {};
      const emitter = input as Pick<NodeJS.ReadableStream, 'once' | 'off'>;
      emitter.once('error', pending);
      process.nextTick(() => emitter.off('error', pending));
    }
    throw input.errored;
  }
  throw new Error('Input closed before the read completed.');
}
