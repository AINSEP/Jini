import { createHash } from 'node:crypto';
import { redactSecrets } from '@jini-ai/core/redaction';

const text = { type: 'string', pattern: '\\S' };
const schema = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });

export function createReminderHandler() {
  return {
    kind: 'reminder',
    inputSchema: schema({ text }, ['text']),
    creationApproval: 'none',
    display: { label: 'Reminder', summarize: input => input.text },
    aheadContent: input => ({ title: 'Reminder', body: redactSecrets({ input: input.text }) }),
    start({ routine, input, catchUp, slotAt, entry }) {
      const body = redactSecrets({ input: input.text });
      const due = slotAt === null ? '' : new Intl.DateTimeFormat('en', {
        timeZone: routine.schedule.timezone, dateStyle: 'medium', timeStyle: 'short',
      }).format(slotAt);
      // Catch-up history and delivery should describe the same occurrence.
      const notification = catchUp && due ? `${body} (was due at ${due})` : body;
      entry({ level: 'info', text: notification });
      return { completion: Promise.resolve({ status: 'succeeded', summary: 'Reminder due.', notify: { text: notification } }) };
    },
  };
}

function finalJson(output) {
  // A final fenced JSON block may follow prose, while a bare JSON object is also supported.
  const candidate = output.match(/```json\s*([\s\S]*?)\s*```\s*$/i)?.[1] ?? output;
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

function runOutcome(input, result) {
  if (result.status === 'failed') return result;
  const output = result.text ?? '';
  const summary = redactSecrets({ input: result.summary ?? output });
  if (input.notifyWhen === 'always') return { status: 'succeeded', summary, notify: { text: redactSecrets({ input: output }) } };
  const verdict = finalJson(output);
  // A missing verdict is visible in history and never delivers speculative output.
  if (typeof verdict?.notify !== 'boolean' || typeof verdict.text !== 'string') {
    return { status: 'failed', errorCode: 'ROUTINE_VERDICT_MISSING', error: 'ROUTINE_VERDICT_MISSING: expected a final JSON object with boolean notify and string text' };
  }
  return { status: 'succeeded', summary, ...(verdict.notify ? { notify: { text: redactSecrets({ input: verdict.text }) } } : {}) };
}

const MATCH_PROMPT = [
  'Return a final JSON object with a text string and a matches array.',
  'Each match must have a title and a stable key based on an item ID from the source. Use the same key when the same item appears again.',
  'Return an empty matches array if nothing matches. Report at most 200 matches with keys of at most 512 characters.',
].join(' ');

function validAgentMatch(item) {
  return typeof item?.key === 'string' && item.key.trim().length > 0 && item.key.length <= 512
    && typeof item.title === 'string';
}

function matchOutcome(result) {
  // An upstream failure retains any failure notice the host supplied.
  if (result.status === 'failed') return result;
  const value = finalJson(result.text ?? '');
  // Invalid output is a failed check, not a successful check with zero matches.
  if (typeof value?.text !== 'string' || !Array.isArray(value.matches) || value.matches.length > 200 || !value.matches.every(validAgentMatch)) {
    return { status: 'failed', errorCode: 'ROUTINE_MATCHES_INVALID', error: 'Expected a JSON result with text and up to 200 keyed matches.' };
  }
  const text = redactSecrets({ input: value.text });
  const matches = value.matches.map(item => ({
    // Stable even when the key contains sensitive source text. Store only its digest.
    key: createHash('sha256').update(item.key, 'utf8').digest('hex'),
    title: redactSecrets({ input: item.title }),
  }));
  return { status: 'succeeded', summary: text, notify: { text }, matches };
}

function launchAgentJob({ startRun, context }) {
  // Other agent schedules retain their existing always or judged completion protocol.
  if (context.routine?.delivery?.notify !== 'new-match') {
    const run = startRun(context);
    return { refs: run.refs, completion: run.completion.then(result => runOutcome(context.input, result)) };
  }
  const run = startRun({ ...context, input: { ...context.input, prompt: context.input.prompt + '\n\n' + MATCH_PROMPT } });
  return { refs: run.refs, completion: run.completion.then(matchOutcome) };
}

export function createAgentRunHandler({ startRun, capabilities }) {
  return {
    kind: 'agent-run',
    inputSchema: schema({ prompt: text, agentId: text, model: text, skillId: text, notifyWhen: { enum: ['always', 'judged'] } }, ['prompt', 'notifyWhen']),
    creationApproval: 'when-agent-created',
    defaultLimits: { costMicros: 1_000_000, timeMs: 15 * 60_000 },
    display: { label: 'Agent job', summarize: input => input.prompt },
    ...(capabilities ? { capabilities } : {}),
    start(context) {
      return launchAgentJob({ startRun, context });
    },
  };
}
