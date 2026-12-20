export async function connectPage(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('Could not connect to Chromium DevTools.')), { once: true });
  });

  let sequence = 0;
  const pending = new Map();
  const exceptions = [];
  socket.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data);
    if (event.method === 'Runtime.exceptionThrown') exceptions.push(event.params.exceptionDetails.text);
    const call = pending.get(event.id);
    if (!call) return;
    pending.delete(event.id);
    if (event.error) call.reject(new Error(`${call.method}: ${event.error.message}`));
    else call.resolve(event.result);
  });
  socket.addEventListener('close', () => {
    for (const call of pending.values()) call.reject(new Error('Chromium closed before completing the fixture check.'));
    pending.clear();
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { method, resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  return { send, exceptions, close: () => socket.close() };
}

export function canvasPage({ send, exceptions, close }) {
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  return {
    eval: evaluate,
    open: (url) => send('Page.navigate', { url }),
    reload: () => send('Page.reload'),
    key: (params) => send('Input.dispatchKeyEvent', params),
    mouse: (params) => send('Input.dispatchMouseEvent', params),
    close,
    async waitFor(expression) {
      // A reload can replace the renderer's JS context while the predicate is in flight.
      return pollUntil(() => evaluate(expression).catch((error) => {
        if (/context (?:was destroyed|with specified id)/iu.test(error.message)) return undefined;
        throw error;
      }), `Canvas condition: ${expression}${exceptions.length ? ` (${exceptions.join(', ')})` : ''}`);
    },
  };
}

export async function pollUntil(check, purpose) {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 75));
  }
  throw new Error(`Timed out waiting for ${purpose}.`);
}
