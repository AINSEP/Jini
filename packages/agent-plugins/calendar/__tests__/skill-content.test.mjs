import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { test } from 'node:test';
import toolFile from '../jini-agent-tools.json' with { type: 'json' };
import sourceFile from '../jini-calendar-sources.json' with { type: 'json' };
import { assertNoConsumerNames } from '../../../../scripts/lib/assert-no-consumer-names.mjs';

const root = new URL('../', import.meta.url);
const skill = new URL('skills/calendar/', root);
const text = await readFile(new URL('SKILL.md', skill), 'utf8');
const citations = body => new Set(body.match(/\bcalendar_[a-z_]+\b/g) ?? []);

test('the skill links the complete reference set and cites exactly the declared tools', async () => {
  const files = await readdir(new URL('references/', skill));
  assert.deepEqual(files.sort(), ['event-source.md', 'recurrence.md', 'store.md']);
  const links = [...text.matchAll(/\]\((?:\.\/)?references\/([^)]+)\)/g)].map(match => match[1]);
  assert.deepEqual(new Set(links), new Set(files));
  const names = new Set(toolFile.tools.map(tool => tool.name));
  assert.deepEqual(citations(text), names);
  const references = await Promise.all(files.map(file => readFile(new URL('references/' + file, skill), 'utf8')));
  const guide = [text, ...references].join('\n');
  assert.deepEqual(citations(guide), names);
  assertNoConsumerNames(guide);
  assert.doesNotMatch(guide, /\bom\b/i);
  assert.doesNotMatch(guide, /\bgoogle\b/i);
  assert.doesNotMatch(guide, /\bfullcalendar\b/i);
  assert.doesNotMatch(guide, /\breact\b/i);
});

test('the skill explains range, series and source boundaries', () => {
  const body = text.replaceAll(/[*_`]/g, '').replaceAll(/\s+/g, ' ');
  assert.match(body, /all[- ]day[^.]*exclusive/i);
  assert.match(body, /(?:recurr|expan)[^.]*bound/i);
  assert.match(body, /moved[^.]*cancelled[^.]*occurrence[^.]*exception/i);
  assert.match(body, /event[- ]source[^.]*read[- ]only/i);
});

test('every declared tool and source resolves to a file in the plugin', async () => {
  assert.equal(sourceFile.schemaVersion, 1);
  assert.deepEqual(sourceFile.sources, [
    { id: 'workspace-calendar', label: 'Workspace calendar', module: 'providers/event-source.mjs' },
  ]);
  for (const entry of [...toolFile.tools, ...sourceFile.sources]) {
    const file = new URL(entry.module, root);
    assert.ok(file.href.startsWith(root.href));
    assert.ok((await stat(file)).isFile(), entry.module);
  }
});
