import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createCalendarStore } from '../lib/store.mjs';
import getKindVisibility from '../tools/get-kind-visibility.mjs';
import setKindVisibility from '../tools/set-kind-visibility.mjs';

test('declares item kind preference tools with read and write effects', async () => {
  const manifest = JSON.parse(await readFile(new URL('../jini-agent-tools.json', import.meta.url), 'utf8'));
  const effects = Object.fromEntries(manifest.tools.map(({ name, effect }) => [name, effect]));
  assert.equal(effects.calendar_get_kind_visibility, 'read');
  assert.equal(effects.calendar_set_kind_visibility, 'write');
});

function workspace() {
  const kinds = [
    { id: 'meeting', name: 'Meeting', color: 'teal', visible: true },
    { id: 'focus', name: 'Focus time', color: 'purple', visible: true },
  ];
  const writes = [];
  const kindPreferences = {
    async get() { return structuredClone(kinds); },
    async setVisible({ kindId, visible, signal }) {
      writes.push({ kindId, visible, signal });
      const kind = kinds.find(({ id }) => id === kindId);
      if (!kind) return undefined;
      kind.visible = visible;
      return this.get();
    },
  };
  return { store: createCalendarStore({}), kindPreferences, writes };
}

test('assistant kind preferences read labels and colours and save independent changes within one workspace', async () => {
  const active = workspace();
  const another = workspace();
  const get = getKindVisibility.withWorkspace(active).invoke;
  const set = setKindVisibility.withWorkspace(active).invoke;
  const signal = new AbortController().signal;
  const initial = await get({ input: {}, signal });
  assert.deepEqual(initial, { kinds: [
    { id: 'meeting', name: 'Meeting', color: 'teal', visible: true },
    { id: 'focus', name: 'Focus time', color: 'purple', visible: true },
  ] });

  const disable = (kindId) => set({ input: { kindId, visible: false }, signal });
  const [meeting, focus] = await Promise.all([disable('meeting'), disable('focus')]);
  assert.equal(meeting.kinds[0].visible, false);
  assert.equal(focus.kinds[1].visible, false);
  assert.deepEqual(active.writes, [
    { kindId: 'meeting', visible: false, signal },
    { kindId: 'focus', visible: false, signal },
  ]);
  assert.deepEqual(await get({ input: {} }), { kinds: initial.kinds.map(kind => ({ ...kind, visible: false })) });
  assert.deepEqual(await getKindVisibility.withWorkspace(another).invoke({ input: {} }), initial);

  assert.deepEqual(await disable('unregistered'), { error: 'NOT_FOUND' });
  assert.deepEqual(await set({ input: { kindId: 'meeting', visible: 'no' } }), { error: 'INVALID_INPUT' });
  assert.equal(active.writes.length, 3);
  assert.deepEqual(await set({ input: { kindId: 'meeting', visible: true } }), {
    kinds: [initial.kinds[0], { ...initial.kinds[1], visible: false }],
  });
});

test('assistant kind preferences are unavailable without the workspace host port', async () => {
  const capabilities = { calendar: { store: createCalendarStore({}) } };
  assert.deepEqual(await getKindVisibility.invoke({ input: {}, capabilities }), { error: 'KIND_PREFERENCES_UNAVAILABLE' });
  assert.deepEqual(await setKindVisibility.invoke({ input: { kindId: 'focus', visible: false }, capabilities }), {
    error: 'KIND_PREFERENCES_UNAVAILABLE',
  });
});
