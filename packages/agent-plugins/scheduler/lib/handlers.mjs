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

function verdictOf(output) {
  // A final fenced JSON block may follow prose, while a bare JSON object is also supported.
  const candidate = output.match(/```json\s*([\s\S]*?)\s*```\s*$/i)?.[1] ?? output;
  try {
    const value = JSON.parse(candidate);
    return typeof value?.notify === 'boolean' && typeof value.text === 'string' ? value : null;
  } catch {
    return null;
  }
}

function runOutcome(input, result) {
  if (result.status === 'failed') return result;
  const output = result.text ?? '';
  const summary = redactSecrets({ input: result.summary ?? output });
  if (input.notifyWhen === 'always') return { status: 'succeeded', summary, notify: { text: redactSecrets({ input: output }) } };
  const verdict = verdictOf(output);
  // A missing verdict is visible in history and never delivers speculative output.
  if (!verdict) return { status: 'failed', errorCode: 'ROUTINE_VERDICT_MISSING', error: 'ROUTINE_VERDICT_MISSING: expected a final JSON object with boolean notify and string text' };
  return { status: 'succeeded', summary, ...(verdict.notify ? { notify: { text: redactSecrets({ input: verdict.text }) } } : {}) };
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
      const run = startRun(context);
      return { refs: run.refs, completion: run.completion.then(result => runOutcome(context.input, result)) };
    },
  };
}
