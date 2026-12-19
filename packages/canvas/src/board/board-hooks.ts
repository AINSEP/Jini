import { orFallback } from '@jini-ai/core/errors/idioms';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import type { CanvasGuide, CanvasSnapshot } from '../contracts.js';
import { thumbnailSignature } from '../thumbnail-signature.js';
import { createBoardSync, type BoardSync } from './board-sync.js';
import { fitOnGrowth } from './grow.js';
import { reconcileBoard } from './reconcile.js';
import { createScreenStore } from './screen-store.js';
import { projectBoard, screenPlacement } from './scene.js';
import { snapDrag } from './snap-drag.js';
import type { BoardCanvasProps, BoardLayoutHandle, BoardSceneChange, BoardSceneController, BoardSceneElement, BoardViewport } from './ports.js';

export function useBoardSnapshot({ board, store, onSaveFailure }: BoardCanvasProps): CanvasSnapshot {
  const source = useMemo(() => createScreenStore({ initial: board, store, onReadFailure: () => onSaveFailure?.('read') }), [board, store, onSaveFailure]);
  return useSyncExternalStore(source.subscribe, source.snapshot, source.snapshot);
}

function useThumbnails({ board, sync, onSaveFailure }: {
  board: CanvasSnapshot; sync: BoardSync; onSaveFailure: BoardCanvasProps['onSaveFailure'];
}): void {
  const captured = useRef(new Map<string, string>());
  useEffect(() => {
    const controller = new AbortController();
    for (const screen of board.screens) {
      const signature = thumbnailSignature({ screen, board });
      if (captured.current.get(screen.id) === signature) continue;
      void sync.thumbnail({ screenId: screen.id }, { signal: controller.signal })
        .then(saved => { if (saved) captured.current.set(screen.id, signature); }, () => {
          if (!controller.signal.aborted) onSaveFailure?.('thumbnail');
        });
    }
    return () => controller.abort();
  }, [board, sync, onSaveFailure]);
}

function useSceneProjection({ controller, projected, live, board, sync, autoFit }: {
  controller: BoardSceneController | null; projected: readonly BoardSceneElement[]; live: RefObject<readonly BoardSceneElement[]>;
  board: CanvasSnapshot; sync: BoardSync; autoFit: boolean;
}): void {
  const prior = useRef<readonly BoardSceneElement[]>([]);
  useEffect(() => {
    if (!controller) return;
    const previous = sync.preserveProjection({ board }) ? projected : prior.current;
    const next = reconcileBoard({ previous, next: projected, local: live.current });
    if (autoFit) fitOnGrowth({ scene: next, previous: prior.current, controller });
    prior.current = projected;
    if (next === live.current) return;
    live.current = next;
    controller.replaceScene({ scene: next });
  }, [controller, live, projected, board, sync, autoFit]);
}

function useLayoutSave({ sync }: { sync: BoardSync }): (scene: readonly BoardSceneElement[]) => void {
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => {
    clearTimeout(debounce.current);
    // The host can await the same flush before closing. An ordinary unmount still starts it.
    void flushLayout(sync);
  }, [sync]);
  return scene => {
    if (!sync.stage({ scene })) return;
    clearTimeout(debounce.current);
    debounce.current = setTimeout(() => { void flushLayout(sync); }, 220);
  };
}

function flushLayout(sync: BoardSync): Promise<boolean> {
  return orFallback({ work: () => sync.flush(), fallback: false, step: 'canvas.board.flushLayout' });
}

interface BoardRuntime {
  readonly initialScene: readonly BoardSceneElement[];
  readonly viewport: RefObject<BoardViewport>;
  readonly onConnect: (controller: BoardSceneController | null) => void;
  readonly onChange: (change: BoardSceneChange) => void;
  readonly selectedIds: readonly string[];
  readonly guides: readonly CanvasGuide[];
  readonly layoutConflict: boolean;
  readonly handle: BoardLayoutHandle;
}

function fixedScreens({ projected, scene }: {
  projected: readonly BoardSceneElement[]; scene: readonly BoardSceneElement[];
}): readonly BoardSceneElement[] {
  const sizes = new Map(projected.filter(row => row.kind === 'screen').map(row => [row.id, row]));
  let changed = false;
  const resized = scene.map(row => {
    const host = sizes.get(row.id);
    if (!host || (host.width === row.width && host.height === row.height)) return row;
    changed = true;
    return { ...row, width: host.width, height: host.height };
  });
  return changed ? resized : scene;
}

// Reconcile host geometry before snapping so drag targets use the projected screen sizes.
export function sceneChangeGeometry({ change, projected, fixedScreenSize, screens, snap }: {
  change: BoardSceneChange; projected: readonly BoardSceneElement[];
  fixedScreenSize: BoardCanvasProps['fixedScreenSize']; screens: CanvasSnapshot['screens']; snap: BoardCanvasProps['snap'];
}) {
  const local = fixedScreenSize ? fixedScreens({ projected, scene: change.scene }) : change.scene;
  const scene = reconcileBoard({ previous: projected, next: projected, local });
  const drag = snap && change.dragging ? snapDrag({ ...change, scene, screens, snap }) : undefined;
  return { scene, next: drag?.scene ?? scene, matches: drag?.guides ?? [] };
}

export function useBoardRuntime({
  props, useThumbnailsHook = useThumbnails, useSceneProjectionHook = useSceneProjection, useLayoutSaveHook = useLayoutSave,
}: {
  props: BoardCanvasProps;
  useThumbnailsHook?: typeof useThumbnails;
  useSceneProjectionHook?: typeof useSceneProjection;
  useLayoutSaveHook?: typeof useLayoutSave;
}): BoardRuntime {
  const { board, mode, store, renderThumbnail, onSelection, onPlacement, onSaveFailure } = props;
  const [layoutConflict, setLayoutConflict] = useState(false);
  const notify = useRef(onSaveFailure);
  notify.current = onSaveFailure;
  const [controller, onConnect] = useState<BoardSceneController | null>(null);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [guides, setGuides] = useState<readonly CanvasGuide[]>([]);
  const snap = mode === 'editable' && !layoutConflict ? props.snap : undefined;
  const projected = useMemo(() => projectBoard({ board }), [board]);
  const [initialScene] = useState(() => projected);
  const live = useRef(initialScene);
  const viewport = useRef<BoardViewport>({ x: 0, y: 0, zoom: 1 });
  const sync = useMemo(() => createBoardSync({ board, mode, store, renderThumbnail, onConflict: () => {
    setLayoutConflict(true);
    notify.current?.('layout');
  } }), [store, renderThumbnail]);
  sync.update({ board, mode });
  useSceneProjectionHook({ controller, projected, live, board, sync, autoFit: props.autoFit !== false });
  useThumbnailsHook({ board, sync, onSaveFailure });
  const schedule = useLayoutSaveHook({ sync });
  const onChange = (change: BoardSceneChange): void => {
    viewport.current = change.viewport;
    const { scene, next, matches } = sceneChangeGeometry({
      change, projected, fixedScreenSize: props.fixedScreenSize, screens: board.screens, snap,
    });
    if (snap || guides.length) setGuides(previous =>
      previous.length === matches.length && previous.every((guide, i) => guide.id === matches[i]!.id) ? previous : matches);
    const changed = JSON.stringify(live.current) !== JSON.stringify(next);
    live.current = next;
    if (next !== change.scene) controller?.replaceScene({ scene: next, ...(next !== scene ? { dragging: true } : {}) });
    if (onPlacement) next.forEach(element => { if (element.kind === 'screen') onPlacement(screenPlacement({ element, viewport: change.viewport })); });
    if (JSON.stringify(selectedIds) !== JSON.stringify(change.selectedIds)) {
      setSelectedIds(change.selectedIds);
      onSelection?.(change.selectedIds);
    }
    if (changed) schedule(next);
  };
  const handle: BoardLayoutHandle = {
    flushLayout: () => flushLayout(sync),
    fit: () => controller?.fit({ scene: live.current }),
    zoom: action => controller?.zoom?.(action),
    refresh: () => controller?.refresh?.(),
    discardConflict() {
      const latest = sync.discardConflict();
      if (!latest) return false;
      live.current = projectBoard({ board: latest });
      controller?.replaceScene({ scene: live.current });
      setLayoutConflict(false);
      return true;
    },
  };
  return { initialScene, viewport, onConnect, onChange, selectedIds, guides: snap ? guides : [], layoutConflict, handle };
}
