const maxDuration = 30 * 60 * 1000;
const maxBytes = 100 * 1024 * 1024;
const extensions = new Map([
  ['audio/webm', 'webm'], ['audio/ogg', 'ogg'], ['audio/mpeg', 'mp3'], ['audio/mp4', 'm4a'],
  ['audio/wav', 'wav'], ['audio/flac', 'flac'], ['audio/aac', 'aac'], ['audio/amr', 'amr'],
]);
const idle = Object.freeze({ phase: 'idle' });

/** A recorder belongs to one host scope. Storage and microphone permissions belong to the host. */
export function createMeetingRecorder({ capture, storage, newId, now, schedule, changed = () => {} }) {
  let state = idle;
  let active;
  let closed = false;
  const clientClosing = new WeakSet();

  function set(next) {
    state = Object.freeze(next);
    changed(state);
    return state;
  }

  function status() {
    return state.phase === 'saved' && !storage.exists(state.file) ? idle : state;
  }

  function finish(session, result) {
    if (active !== session) return;
    session.cancelTimer?.();
    active = undefined;
    session.complete(set(result));
  }

  function send(session, action) {
    if (capture.isOpen(session.client)) capture.send(session.client, { action, id: session.id });
  }

  function abort(session, next) {
    finish(session, next);
    send(session, 'discard');
  }

  function watch(session, ms, error) {
    session.cancelTimer?.();
    session.cancelTimer = schedule(ms, () => abort(session, { phase: 'failed', error }));
  }

  function start({ client, conversationId }) {
    if (active) throw new Error('A microphone recording is already in progress.');
    if (closed || !client || clientClosing.has(client) || !capture.isOpen(client)) {
      throw new Error('Open a recording window before starting the microphone.');
    }
    const { promise, resolve } = Promise.withResolvers();
    const session = { id: newId(), client, conversationId, finished: promise, complete: resolve };
    active = session;
    watch(session, 60_000, 'Microphone permission timed out.');
    const result = set({ phase: 'starting', id: session.id });
    send(session, 'start');
    return result;
  }

  function flush(session) {
    if (session.stopping || session.writing) return session.finished;
    if (!capture.isOpen(session.client)) {
      disconnect(session.client);
      return session.finished;
    }
    session.stopping = true;
    if (state.phase === 'recording') set({ ...state, phase: 'saving' });
    watch(session, 12_000, 'The microphone did not return the recording.');
    send(session, 'stop');
    return session.finished;
  }

  function stop(id) {
    const current = status();
    // The UI and agent can both await an in-flight stop or retry a successful stop.
    if (current.phase === 'saved' && current.id === id) return Promise.resolve(current);
    if (active?.id !== id || state.phase === 'starting') throw new Error('This recording is unavailable to stop.');
    return flush(active);
  }

  function discardTarget(id) {
    const current = status();
    if (current.phase === 'saved' && current.id === id) return { id, reference: current.file.reference };
    // Avoid racing a storage write after the user confirms discarding an active session.
    if (active?.id !== id || active.stopping || active.writing) throw new Error('This recording is unavailable to discard.');
    return { id };
  }

  async function discard(id, expected) {
    const target = discardTarget(id);
    if (target.reference !== expected.reference) throw new Error('The recording changed after approval.');
    if (target.reference) {
      await storage.trash({ reference: target.reference });
      if (state.id === id) return set(idle);
      return status();
    }
    abort(active, idle);
    return state;
  }

  function markStarted(session) {
    if (state.phase !== 'starting') return;
    // A closing window can ask for its final chunk while permission is still pending.
    if (!session.stopping) watch(session, maxDuration + 12_000, 'The microphone recording timed out.');
    set({ phase: session.stopping ? 'saving' : 'recording', id: session.id, startedAt: now() });
  }

  async function save(session, audio) {
    const { startedAt } = state;
    session.cancelTimer?.();
    session.writing = true;
    set({ phase: 'saving', id: session.id, startedAt });
    try {
      const { mime, base64 } = audio;
      const extension = extensions.get(mime);
      // Bound the encoded input before allocating a decoded buffer.
      if (!extension || typeof base64 !== 'string' || base64.length > Math.ceil(maxBytes / 3) * 4) throw new Error('Invalid audio.');
      const bytes = Buffer.from(base64, 'base64');
      if (!bytes.length || bytes.length > maxBytes || bytes.toString('base64') !== base64) throw new Error('Invalid audio.');
      const stamp = new Date(startedAt).toISOString().slice(0, 19).replace(/[:T]/gu, '-');
      const file = await storage.save({ name: `Microphone-${stamp}Z.${extension}`, bytes, mime, conversationId: session.conversationId });
      finish(session, { phase: 'saved', id: session.id, startedAt, file });
    } catch {
      finish(session, { phase: 'failed', error: 'Could not save the microphone recording.' });
    }
  }

  function disconnect(client) {
    if (active?.client === client && !active.writing) {
      abort(active, { phase: 'failed', error: 'The recording window closed.' });
    }
  }

  async function accept(client, event) {
    const session = active;
    if (!session || session.id !== event.id || session.client !== client || session.writing) return;
    if (event.action === 'started') markStarted(session);
    if (event.action === 'failed') finish(session, { phase: 'failed', error: 'Microphone access or capture failed.' });
    if (event.action === 'audio' && ['recording', 'saving'].includes(state.phase)) await save(session, event.audio);
  }

  return {
    status, start, stop, discard, discardTarget, accept, disconnect,
    closeWindow(client) {
      clientClosing.add(client);
      return active?.client === client ? flush(active) : undefined;
    },
    close() {
      closed = true;
      return active ? flush(active) : undefined;
    },
  };
}
