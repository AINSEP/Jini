import { orFallback, orFallbackSync } from '@jini-ai/core/errors/idioms';
import type { CanvasSnapshot } from '../contracts.js';
import type { BoardStorePort } from '../ports.js';
import { saveBoardLayout } from '../commands/board.js';
import { layoutEdit } from './layout-edit.js';
import { projectBoard } from './scene.js';
import type { BoardMode, BoardSceneElement } from './ports.js';

type Scene = readonly BoardSceneElement[];
type View = { board: CanvasSnapshot; mode: BoardMode };
type Options = Parameters<BoardStorePort['saveLayout']>[1];

export interface LayoutSync {
  update(view: View): void;
  stage(required: { scene: Scene }): boolean;
  flush(options?: Options): Promise<boolean>;
  preserveProjection(required: { board: CanvasSnapshot }): boolean;
}

function sameProjection(left: CanvasSnapshot, right: CanvasSnapshot): boolean {
  if (left.revision !== right.revision) return false;
  return JSON.stringify(projectBoard({ board: left })) === JSON.stringify(projectBoard({ board: right }));
}

export function createLayoutSync({ initial, store, onConflict }: {
  initial: View; store: BoardStorePort; onConflict?: (() => void) | undefined;
}): LayoutSync {
  let view = initial;
  let base = initial.board;
  let dirty: Scene | undefined;
  let sent: CanvasSnapshot | undefined;
  let inFlight: Promise<boolean> | undefined;
  let conflict = false;

  function blocked(): false {
    if (conflict) return false;
    conflict = true;
    onConflict?.();
    return false;
  }

  async function write(scene: Scene, options: Options): Promise<boolean> {
    if (view.mode !== 'editable' || view.board.revision > base.revision || options?.signal?.aborted) return blocked();
    const edit = layoutEdit({ board: base, scene });
    if (!edit) return true;
    // Predict only the exact acknowledged mutation. A newer host revision is a conflict, not a rebase.
    const projected = orFallbackSync({
      work: () => saveBoardLayout({ board: base, input: { ...edit } }), fallback: undefined, step: 'canvas.layout.project',
    });
    if (!projected) return blocked();
    sent = projected === base ? base : { ...projected, revision: base.revision + 1 };
    const ok = await orFallback({
      work: () => store.saveLayout(edit, options ?? {}), fallback: false, step: 'canvas.layout.write',
    });
    if (!ok) return blocked();
    base = sent;
    sent = undefined;
    return true;
  }

  async function drain(options: Options): Promise<boolean> {
    if (conflict) return false;
    while (dirty) {
      const scene = dirty;
      if (!await write(scene, options)) return false;
      if (dirty === scene) dirty = undefined;
    }
    return true;
  }

  function flush(options: Options = {}): Promise<boolean> {
    if (conflict || !dirty) return Promise.resolve(!conflict);
    if (inFlight) return inFlight.then(ok => ok && flush(options));
    inFlight = drain(options).finally(() => { inFlight = undefined; });
    return inFlight;
  }

  return {
    update(next) {
      view = next;
      if (!dirty && !inFlight && next.board.revision > base.revision) base = next.board;
    },
    stage({ scene }) {
      if (view.mode !== 'editable') return false;
      if (!dirty && !inFlight && view.board.revision > base.revision) base = view.board;
      if (!dirty && !layoutEdit({ board: base, scene })) return false;
      dirty = scene;
      return true;
    },
    flush,
    preserveProjection({ board }) {
      if (!dirty) return false;
      return sameProjection(board, sent ?? base);
    },
  };
}
