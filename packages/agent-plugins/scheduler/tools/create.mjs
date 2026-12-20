import { refusal, schedulerTool } from '../lib/tool.mjs';

function parseInstant(at) {
  if (Number.isSafeInteger(at) && at > 0 && at <= 8_640_000_000_000_000) return at;
  // Local timestamps would be interpreted in the server's zone.
  if (typeof at === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(at) && Number.isFinite(Date.parse(at))) return Date.parse(at);
  throw refusal('INVALID_SCHEDULE', 'use an ISO timestamp with an offset or epoch milliseconds');
}

async function reminderTime(remind, resolveAnchor, signal) {
  if (!remind.anchor) return parseInstant(remind.at);
  const start = await resolveAnchor?.(remind.anchor, { signal });
  if (start == null) throw refusal('ROUTINE_ANCHOR_MISSING', `event "${remind.anchor.id}" could not be found`);
  return parseInstant(start) + remind.anchor.offsetMs;
}

export default schedulerTool(async ({ scheduler, input, timeZone, resolveAnchor, signal }) => {
  const { remind } = input;
  if (!remind) return scheduler.create(input, { signal });
  return scheduler.create({
    name: remind.name ?? remind.text.trim().slice(0, 120),
    schedule: { kind: 'once', at: await reminderTime(remind, resolveAnchor, signal), timezone: timeZone },
    job: { kind: 'reminder', input: { text: remind.text.trim() } },
    missedRun: 'catch-up-one',
    delivery: { channels: ['desktop'], severity: remind.severity ?? 'normal' },
    ...(remind.anchor ? { anchor: remind.anchor } : {}),
  }, { signal });
}, ({ input }, workspace) => {
  const remind = input.remind;
  const zone = workspace?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const at = remind?.at ?? input.schedule?.at;
  const time = at === undefined ? input.schedule?.time ?? input.schedule?.expression ?? 'relative to event' :
    new Intl.DateTimeFormat('en', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(parseInstant(at));
  return [`${remind ? 'Reminder' : 'Schedule'}: ${remind?.text ?? input.name}, ${time} ${zone}`];
});
