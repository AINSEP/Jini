import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { diffCheckpoint, stepFlow, type CanvasSnapshot } from '../index.js';
import { createMemoryCanvasStore } from '../test-support/memory-store.js';

const sampleFiles = ['event-schedule.json', 'resource-checkout.json'];

describe('sample design boards', () => {
  it.each(sampleFiles)('round-trips %s through a board revision and checkpoint', async (file) => {
    const path = resolve(dirname(fileURLToPath(import.meta.url)), '../../examples', file);
    const board = JSON.parse(readFileSync(path, 'utf8')) as CanvasSnapshot;
    const first = board.screens[0]!;
    const hotspot = board.hotspots[0]!;
    expect(board.startScreenId).toBe(first.id);
    expect(first.html).toContain(`data-agent-element="${hotspot.handle}"`);
    expect(stepFlow({ board, state: { screenId: first.id, history: [] }, hotspotId: hotspot.id })).toEqual({
      screenId: hotspot.targetId, history: [first.id],
    });

    const store = createMemoryCanvasStore({ boards: [board] });
    const turn = { boardId: board.id, principal: { kind: 'user', id: 'sample-owner', roles: [] }, run: { id: 'sample-turn' } } as const;
    const next = { ...board, revision: board.revision + 1, screens: [{ ...first, x: first.x + 16 }, ...board.screens.slice(1)] };
    expect(await store.commit({ ...turn, expectedRevision: board.revision, next })).toBe(true);
    await store.finishTurn({ ...turn, status: 'completed' });
    expect(await store.read({ boardId: board.id })).toEqual(next);
    const [checkpoint] = await store.checkpoints({ boardId: board.id });
    expect(checkpoint).toMatchObject({ before: board, after: next, status: 'completed' });
    expect(diffCheckpoint(checkpoint!)).toEqual([{ id: first.id, kind: 'screen', change: 'updated' }]);
  });
});
