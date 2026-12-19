import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMeetingRecorder } from '../recorder.mjs';
import { bindMeetingTools } from '../meeting-tools.mjs';

const client = {};
const context = { conversationId: 'meeting-chat' };
const audio = { mime: 'audio/wav', base64: 'AQID' };

function fixture() {
  const captureCalls = [];
  const saved = [];
  const trashed = [];
  const timers = new Set();
  const recorder = createMeetingRecorder({
    capture: { isOpen: value => value === client, send: (_client, action) => captureCalls.push(action) },
    storage: {
      exists: () => true,
      async save(value) { saved.push(value); return { reference: 'recording-1' }; },
      async trash(value) { trashed.push(value); },
    },
    newId: () => 'active', now: () => 0,
    schedule: (ms, callback) => {
      const timer = { ms, callback };
      timers.add(timer);
      return () => timers.delete(timer);
    },
  });
  return { recorder, captureCalls, saved, trashed, timers };
}

test('requires approval, saves from the exact capture client, and coalesces repeated stops', async () => {
  const { recorder, saved, captureCalls } = fixture();
  const tools = bindMeetingTools({ recorder, captureTarget: () => ({ client, label: 'Window' }),
    approve: async details => { assert.equal(details.action, 'start_microphone'); assert.deepEqual(captureCalls, []); return true; } });
  assert.deepEqual(await tools.recording_start({}, context), { phase: 'starting', id: 'active' });
  await recorder.accept({}, { action: 'started', id: 'active' });
  assert.equal(recorder.status().phase, 'starting');
  await recorder.accept(client, { action: 'started', id: 'active' });
  const pending = tools.recording_stop({ id: 'active' });
  assert.equal(tools.recording_stop({ id: 'active' }), pending);
  await recorder.accept(client, { action: 'audio', id: 'active', audio });
  assert.deepEqual(await pending, { phase: 'saved', id: 'active', startedAt: 0, file: { reference: 'recording-1' } });
  assert.deepEqual(saved, [{
    name: 'Microphone-1970-01-01-00-00-00Z.wav', bytes: Buffer.from([1, 2, 3]), mime: 'audio/wav', conversationId: 'meeting-chat',
  }]);
  assert.deepEqual(captureCalls, [{ action: 'start', id: 'active' }, { action: 'stop', id: 'active' }]);
});

test('permission timeout releases the session without saving the recording', () => {
  const { recorder, saved, captureCalls, timers } = fixture();
  recorder.start({ client, ...context });
  const [timer] = timers;
  assert.equal(timer.ms, 60_000);
  timer.callback();
  assert.deepEqual(recorder.status(), { phase: 'failed', error: 'Microphone permission timed out.' });
  assert.deepEqual(captureCalls.at(-1), { action: 'discard', id: 'active' });
  assert.deepEqual(saved, []);
});

test('discards the active session only after approval', async () => {
  const { recorder, captureCalls } = fixture();
  recorder.start({ client, ...context });
  const deny = bindMeetingTools({ recorder, approve: () => false });
  await assert.rejects(deny.recording_discard({ id: 'active' }, context), /not approved/);
  assert.equal(recorder.status().phase, 'starting');
  const allow = bindMeetingTools({ recorder, approve: () => true });
  assert.deepEqual(await allow.recording_discard({ id: 'active' }, context), { phase: 'idle' });
  assert.deepEqual(captureCalls.at(-1), { action: 'discard', id: 'active' });
});

test('a selected transcript must retain its revision while the operator approves sharing', async () => {
  let revision = 'v1';
  const grants = [];
  const documents = {
    async getSelectedTranscript({ reference, context: current }) {
      assert.equal(current.conversationId, 'meeting-chat');
      return { reference, revision, name: 'Transcript' };
    },
    grant(input) { grants.push(input); },
  };
  const input = { reference: 'transcript-1' };
  const stale = bindMeetingTools({ documents, approve: () => { revision = 'v2'; return true; } });
  await assert.rejects(stale.recording_prepare_review(input, context), /transcript changed/);
  assert.deepEqual(grants, []);
  const tools = bindMeetingTools({ documents, approve: details => details.action === 'share_transcript' });
  assert.deepEqual(await tools.recording_prepare_review(input, context), { ...input, revision: 'v2', name: 'Transcript' });
  assert.deepEqual(grants, [{ ...input, revision: 'v2', context }]);
});
