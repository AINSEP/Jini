import { bounds, dayBounds, overlaps } from './range.mjs';
import { DAY, localTime } from './timing.mjs';
import { check } from './validate.mjs';

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '=': '&#61;', ':': '&#58;' };
function escape(text) {
  return String(text).replace(/[&<>"'=:]/g, char => entities[char]);
}

function display(event, zone) {
  const start = event.allDay ? event.start : localTime(Date.parse(event.start), zone);
  const last = Date.parse(event.end) - 1;
  const through = event.allDay ? new Date(last).toISOString() : localTime(last, zone);
  const label = event.allDay ? 'All day' : start.slice(11, 16);
  return {
    first: start.slice(0, 10), last: through.slice(0, 10), start,
    html: `<li>${label} · ${escape(event.title)}</li>`,
  };
}

// Hosts choose public occurrences before rendering. Never fetch workspace data or emit private fields.
export function renderCalendarExportHtml({ events, view = 'month', rangeStart, rangeEnd, timeZone = 'UTC', locale }) {
  check(view === 'month' || view === 'list', 'INVALID_VIEW');
  const range = bounds({ start: rangeStart, end: rangeEnd, timeZone });
  const { start, end } = dayBounds(range);
  const rows = events.filter(event => overlaps(event, range)).map(event => display(event, timeZone))
    .sort((a, b) => a.start.localeCompare(b.start));
  const format = locale && new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const days = [];
  for (let ms = Date.parse(start); ms < Date.parse(end); ms += DAY) {
    const day = new Date(ms).toISOString().slice(0, 10);
    const items = rows.filter(row => row.first <= day && day <= row.last).map(row => row.html).join('');
    if (!items && view === 'list') continue;
    const label = format ? escape(format.format(ms)) : day;
    days.push(`<li><time datetime="${day}">${label}</time><ul>${items}</ul></li>`);
  }
  if (!rows.length) return '<p class="jini-calendar-export">No events in this range.</p>';
  return `<ol class="jini-calendar-export" data-view="${view}">${days.join('')}</ol>`;
}
