import { orFallback, orFallbackSync } from '@jini-ai/core/errors/idioms';
import type { CanvasSnapshot } from '../contracts.js';
import type { BoardStorePort } from '../ports.js';
import { saveBoardLayout } from '../commands/board.js';
import { rebaseLayout } from './rebase-layout.js';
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
  discardConflict(): CanvasSnapshot | undefined;
  preserveProjection(required: { board: CanvasSnapshot }): boolean;
}

function sameProjection(left: CanvasSnapshot, right: CanvasSnapshot): boolean {
  if (left.revision !== right.revision) return false;
  return JSON.stringify(projectBoard({ board: left })) === JSON.stringify(projectBoard({ board: right }));
}

// Predict only the exact acknowledged mutation. A newer host revision is a conflict, not a rebase,
// unless advance() first merges the staged scene onto it with rebaseLayout.
function predict({ base, scene }: { base: CanvasSnapshot; scene: Scene }) {
  const edit = layoutEdit({ board: base, scene });
  if (!edit) return { edit, board: base };
  const projection = orFallbackSync({
    work: () => saveBoardLayout({ board: base, input: { ...edit } }), fallback: undefined, step: 'canvas.layout.project',
  });
  if (!projection) return undefined;
  return { edit, board: projection === base ? base : { ...projection, revision: base.revision + 1 } };
}

async function writeLayout({ store, edit, options }: {
  store: BoardStorePort; edit: Parameters<BoardStorePort['saveLayout']>[0]; options: Options;
}) {
  return orFallback({ work: () => store.saveLayout(edit, options ?? {}), fallback: undefined, step: 'canvas.layout.write' });
}

type DrainStep = 'committed' | 'retry' | 'blocked';

/** Decides whether a rejected layout write is tried again. A subscription may have delivered
 * a new revision during the CAS. Retry once against that revision only, never blindly resend
 * a rejected write. Pure, O(1). */
export function retriesRejectedWrite({ retried, latest, base }: {
  retried: boolean; latest: CanvasSnapshot; base: CanvasSnapshot;
}): boolean {
  return !retried && latest.revision > base.revision;
}

function canWrite({ view, options }: { view: View; options: Options }): boolean {
  return view.mode === 'editable' && !options?.signal?.aborted;
}

function layoutWriter({ store, onConflict }: { store: BoardStorePort; onConflict?: (() => void) | undefined }) {
  let conflict = false;
  let sent: CanvasSnapshot | undefined;
  return {
    get conflict() { return conflict; },
    reset() { conflict = false; },
    blocked(): false {
      if (!conflict) {
        conflict = true;
        onConflict?.();
      }
      return false;
    },
    echo(board: CanvasSnapshot) { return !!sent && sameProjection(board, sent); },
    async commit({ base, scene, options }: { base: CanvasSnapshot; scene: Scene; options: Options }) {
      const projected = predict({ base, scene });
      if (!projected) return undefined;
      if (!projected.edit) return base;
      sent = projected.board;
      const ok = await writeLayout({ store, edit: projected.edit, options });
      sent = undefined;
      return ok ? projected.board : ok;
    },
  };
}

export function createLayoutSync({ initial, store, onConflict }: {
  initial: View; store: BoardStorePort; onConflict?: (() => void) | undefined;
}): LayoutSync {
  let view = initial;
  let base = initial.board;
  let dirty: Scene | undefined;
  let acknowledged: CanvasSnapshot | undefined;
  let inFlight: Promise<boolean> | undefined;
  const writer = layoutWriter({ store, onConflict });

  function advance(): boolean {
    if (view.board.id !== base.id) return false;
    if (view.board.revision <= base.revision) return true;
    if (dirty) {
      const merged = rebaseLayout({ base, board: view.board, scene: dirty });
      if (!merged) return false;
      dirty = merged;
    }
    base = view.board;
    return true;
  }

  /** One compare-and-set of the staged scene against the current base. The caller passes
   * the scene read after advance(), which may have rebased it onto a newer revision. */
  async function attempt({ scene, options, retried }: {
    scene: Scene; options: Options; retried: boolean;
  }): Promise<DrainStep> {
    const result = await writer.commit({ base, scene, options });
    if (result === undefined) return 'blocked';
    if (!result) return retriesRejectedWrite({ retried, latest: view.board, base }) ? 'retry' : 'blocked';
    acknowledged = result;
    base = result;
    if (dirty === scene) dirty = undefined;
    return 'committed';
  }

  async function drain(options: Options): Promise<boolean> {
    let retried = false;
    while (dirty) {
      if (!advance() || !canWrite({ view, options })) return writer.blocked();
      const step = await attempt({ scene: dirty, options, retried });
      if (step === 'blocked') return writer.blocked();
      retried = step === 'retry';
    }
    return true;
  }

  function flush(options: Options = {}): Promise<boolean> {
    if (writer.conflict || !dirty) return Promise.resolve(!writer.conflict);
    if (inFlight) return inFlight.then(ok => ok && flush(options));
    // A store may publish synchronously inside saveLayout. Mark this write active
    // before calling it, so a subscription cannot advance the comparison base.
    let start!: (work: Promise<boolean>) => void;
    const pending = new Promise<boolean>(resolve => { start = resolve; });
    inFlight = pending.finally(() => { inFlight = undefined; });
    start(drain(options));
    return inFlight;
  }

  return {
    update(next) {
      view = next;
      if (!writer.conflict && !inFlight) advance();
    },
    stage({ scene }) {
      if (view.mode !== 'editable' || writer.conflict) return false;
      if (!inFlight && !advance()) return writer.blocked();
      if (!dirty && !layoutEdit({ board: base, scene })) return false;
      dirty = scene;
      return true;
    },
    flush,
    discardConflict() {
      if (!writer.conflict || view.board.id !== base.id) return undefined;
      if (view.board.revision >= base.revision) base = view.board;
      dirty = undefined;
      writer.reset();
      return base;
    },
    preserveProjection({ board }) {
      return !!dirty && (writer.echo(board) || (!!acknowledged && sameProjection(board, acknowledged)));
    },
  };
}
