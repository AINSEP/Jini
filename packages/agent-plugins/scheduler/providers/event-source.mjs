const sixHours = 6 * 60 * 60_000;

function entry(row, start, allDay) {
  return { id: `scheduler:${row.id}:${start}`, title: row.name, start,
    end: allDay ? new Date(Date.parse(start) + 86_400_000).toISOString().slice(0, 10) : new Date(Date.parse(start) + 60_000).toISOString(),
    allDay, readOnly: true, scheduleId: row.id, href: `/scheduler?id=${encodeURIComponent(row.id)}` };
}

// Timing comes from the host's routine engine, including DST and persisted next slots.
export function createSchedulerEventSource({ occurrences }) {
  return {
    id: 'scheduler',
    async list(range) {
      range.signal?.throwIfAborted();
      const rows = await occurrences(range);
      const date = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: range.timeZone ?? 'UTC' });
      const events = new Map();
      for (const row of rows) {
        const dense = row.nextAt != null && row.nextAt - row.at < sixHours || row.previousAt != null && row.at - row.previousAt < sixHours;
        const start = dense ? date.format(row.at) : new Date(row.at).toISOString();
        const event = entry(row, start, dense);
        events.set(event.id, event);
      }
      return [...events.values()].sort((a, b) => a.start.localeCompare(b.start));
    },
  };
}

export default function schedulerSource({ scheduler }) {
  return createSchedulerEventSource({ occurrences: range => scheduler.occurrences(range) });
}
