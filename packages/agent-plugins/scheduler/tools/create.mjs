import { describeSchedule, refusal, schedulerTool } from '../lib/tool.mjs';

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
}, async ({ input }, workspace) => {
  const remind = input.remind;
  if (!remind) return [describeSchedule(input.name, input.schedule, workspace?.timeZone)];
  const name = `Reminder: "${remind.text}"`;
  // When an unbound manifest describes an anchor, keep the event identity in the copy.
  if (remind.anchor && !workspace?.resolveAnchor) return [`${name}, relative to event ${remind.anchor.id}`];
  const at = await reminderTime(remind, workspace?.resolveAnchor);
  return [describeSchedule(name, { kind: 'once', at }, workspace?.timeZone)];
});
