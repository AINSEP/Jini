/** The host binds these callbacks to its calendar event bus and scoped commands. */
export function bindReminderAnchors({ subscribe, listAnchored, move, cancel, report, resolveStart = event => event.startAt ?? event.event?.start }) {
  async function reconcile(event) {
    const routines = await listAnchored({ source: 'calendar', id: event.id });
    for (const routine of routines) {
      // Check the revision in the host write so a concurrent edit keeps its new anchor.
      const options = { expectedRevision: routine.revision };
      if (event.type === 'calendar.event.deleted') {
        await cancel(routine.id, { ...options, note: 'Event deleted' });
      } else {
        const start = await resolveStart(event, routine);
        const at = (typeof start === 'number' ? start : Date.parse(start)) + routine.anchor.offsetMs;
        // A host can resolve all-day and recurring anchors in its own calendar time zone.
        if (!Number.isFinite(at)) throw new Error('ROUTINE_ANCHOR_INVALID: calendar event has no valid start time');
        await move(routine.id, { ...routine.schedule, at }, options);
      }
    }
  }
  return subscribe(event => {
    if (event.type === 'calendar.event.changed' || event.type === 'calendar.event.deleted') {
      return reconcile(event).catch(report);
    }
  });
}
