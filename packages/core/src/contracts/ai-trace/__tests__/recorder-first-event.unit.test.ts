import { expect, it } from 'vitest';
import { createAiTraceRecorder } from '../recorder.js';
import { createRecordingAiTraceSink } from '../sinks.js';

it('keeps the first sign of life apart from the first text of a turn', () => {
  const sink = createRecordingAiTraceSink();
  let now = 10;
  const recorder = createAiTraceRecorder({ sink, runId: 'r', agentId: 'a' }, { now: () => now });
  recorder.start({});
  now = 25;
  recorder.observe({ type: 'thinking_delta', delta: 'checking' });
  now = 70;
  recorder.observe({ type: 'text_delta', delta: 'answer' });
  recorder.finish({ outcome: 'succeeded' });
  expect(sink.events.find(event => event.kind === 'model_turn')).toMatchObject({ firstEventMs: 15, ttftMs: 60 });
});
