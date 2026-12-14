import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseAgentPluginExports } from '@jini-ai/agent-plugins/manifest';
import manifest from '../plugin.json' with { type: 'json' };

test('events-calendar declares a validated fallback and stylesheet', async () => {
  const extension = manifest.extensions.jini;
  const result = parseAgentPluginExports({ extension, provides: extension.provides });
  assert.equal(result.ok, true, result.errors?.join(', '));
  assert.deepEqual(result.warnings, []);
  const entry = result.metadata.exports?.['events-calendar'];
  assert.equal(entry?.staticExport, 'fallback-only');
  assert.equal(entry.consent, 'necessary');
  assert.equal(entry.version, 1);
  assert.equal(entry.props.additionalProperties, false);
  assert.deepEqual(entry.props.properties.view.enum, ['month', 'list']);
  const read = name => readFile(new URL('../' + name, import.meta.url), 'utf8');
  assert.match(await read(entry.template), /No events have been published/);
  assert.match(await read(entry.styles), /jini-calendar-export/);
});

const events = [
  { title: 'Holiday', allDay: true, start: '2026-03-02', end: '2026-03-03' },
  { title: 'Talk', allDay: false, start: '2026-03-02T18:00Z', end: '2026-03-02T19:00Z' },
  { title: 'Daily', originalStart: '2026-03-04T02:00Z', allDay: false,
    start: '2026-03-04T02:00Z', end: '2026-03-04T03:00Z' },
];
const options = {
  events, timeZone: 'America/Los_Angeles', rangeStart: '2026-03-02T08:00Z', rangeEnd: '2026-03-05T08:00Z',
};
const days = [
  '<li><time datetime="2026-03-02">2026-03-02</time><ul><li>All day · Holiday</li><li>10:00 · Talk</li></ul></li>',
  '<li><time datetime="2026-03-03">2026-03-03</time><ul><li>18:00 · Daily</li></ul></li>',
  '<li><time datetime="2026-03-04">2026-03-04</time><ul></ul></li>',
];

for (const view of ['month', 'list']) {
  test('publish ' + view + ' as escaped, script-free local dates', async () => {
    const { renderCalendarExportHtml } = await import('@jini-ai/agent-plugins/calendar/lib/export.mjs');
    const body = days.slice(0, view === 'month' ? 3 : 2).join('');
    assert.equal(renderCalendarExportHtml({ ...options, view }),
      '<ol class="jini-calendar-export" data-view="' + view + '">' + body + '</ol>');
    const title = '<script>" onload=javascript:alert(1)';
    const html = renderCalendarExportHtml({ ...options, view, events: [{ ...events[0], title }] });
    assert.match(html, /&lt;script&gt;&quot;/);
    assert.doesNotMatch(html, /<script|\son\w+\s*=|javascript:/i);
  });
}
