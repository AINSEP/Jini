const messages = new Map([
  ['CHANGED', 'This event changed. Refresh the calendar before editing it again.'],
  ['EVENT_MISMATCH', 'This event no longer matches what is shown. Refresh the calendar and try again.'],
  ['NOT_FOUND', 'This event no longer exists. Refresh the calendar.'],
  ['INVALID_SPAN', 'Choose an end after the start.'],
  ['TIME_GAP', 'That time is skipped by a clock change. Choose a different time.'],
  ['TIME_AMBIGUOUS', 'That time occurs twice. Choose a different time.'],
  ['INVALID_TITLE', 'Enter an event title.'],
]);

export const empty = 'No events in this range.';
export const loading = 'Loading events…';
export const limit = 'Showing the first 200 events. Choose a shorter range to see more.';
export const more = (count) => `+${count} more`;
export function refusal({ code }) {
  return messages.get(code) ?? 'Calendar unavailable. Please try again.';
}
