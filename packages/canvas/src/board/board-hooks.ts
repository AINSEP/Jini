import { orFallback } from '@jini-ai/core/errors/idioms';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type RefObject } from 'react';
import type { CanvasGrid, CanvasSnapshot } from '../contracts.js';
import { thumbnailSignature } from '../thumbnail-signature.js';
import { createBoardSync, type BoardSync } from './board-sync.js';
import { fitOnGrowth } from './grow.js';
import { reconcileBoard } from './reconcile.js';
import { createScreenStore } from './screen-store.js';
import type { DragGuides } from './GuidesOverlay.js';
import { equalGap, projectGuideAnchors, snapAxis } from './snap.js';
import { projectBoard, screenPlacement } from './scene.js';
import type { BoardCanvasProps, BoardCardDrag, CanvasSnapAxis, CanvasSnapPort, BoardLayoutHandle, BoardSceneChange, BoardSceneController, BoardSceneElement, BoardViewport } from './ports.js';

export function useBoardSnapshot({ board, store, onSaveFailure }: BoardCanvasProps): CanvasSnapshot {
  const source = useMemo(() => createScreenStore({ initial: board, store, onReadFailure: () => onSaveFailure?.('read') }), [board, store, onSaveFailure]);
  return useSyncExternalStore(source.subscribe, source.snapshot, source.snapshot);
}

function useThumbnails({ board, sync, onSaveFailure }: {
  board: CanvasSnapshot; sync: BoardSync; onSaveFailure: BoardCanvasProps['onSaveFailure'];
}): void {
  const captured = useMemo(() => new Map<string, string>(), [board.id, sync]);
  useEffect(() => {
    const screenIds = new Set(board.screens.map(screen => screen.id));
    for (const id of captured.keys()) {
      if (!screenIds.has(id)) captured.delete(id);
    }
    const controller = new AbortController();
    for (const screen of board.screens) {
      const signature = thumbnailSignature({ screen, board });
      if (captured.get(screen.id) === signature) continue;
      void sync.thumbnail({ screenId: screen.id }, { signal: controller.signal })
        .then(saved => { if (saved && !controller.signal.aborted) captured.set(screen.id, signature); }, () => {
          if (!controller.signal.aborted) onSaveFailure?.('thumbnail');
        });
    }
    return () => controller.abort();
  }, [board, captured, sync, onSaveFailure]);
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
  readonly layoutConflict: boolean;
  readonly dragGuides: DragGuides | null;
  readonly adjustCardDrag: NonNullable<ComponentProps<BoardCanvasProps['scene']['Surface']>['adjustCardDrag']> | undefined;
  readonly onCardDrag: (drag: BoardCardDrag | null) => void;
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

type Bounds = Pick<BoardSceneElement, 'x' | 'y' | 'width' | 'height'>;
const axes = ['x', 'y'] as const;
const noCorrection = { x: 0, y: 0 };

function isCard(row: BoardSceneElement): boolean {
  return row.kind === 'screen' || row.kind === 'note' || row.kind === 'image' || row.kind === 'vector';
}

function range(row: Bounds, axis: CanvasSnapAxis) {
  return { start: row[axis], end: row[axis] + (axis === 'x' ? row.width : row.height) };
}

function bounds(rows: readonly BoardSceneElement[]): Bounds {
  const x = Math.min(...rows.map(row => row.x));
  const y = Math.min(...rows.map(row => row.y));
  return { x, y, width: Math.max(...rows.map(row => row.x + row.width)) - x,
    height: Math.max(...rows.map(row => row.y + row.height)) - y };
}

function sameCardSize(original: BoardSceneElement, proposed: BoardSceneElement): boolean {
  return proposed.kind === original.kind && proposed.width === original.width && proposed.height === original.height;
}

function groupFor(drag: BoardCardDrag, scene: readonly BoardSceneElement[]) {
  // A custom driver must propose a translation of managed cards, with one correction for the whole group.
  if (drag.kind !== 'move' || drag.elements.length === 0 || !Number.isFinite(drag.viewport.zoom) || drag.viewport.zoom <= 0) return null;
  const ids = new Set(drag.elements.map(row => row.id));
  const cards = scene.filter(isCard);
  const selected = new Map(cards.filter(row => ids.has(row.id)).map(row => [row.id, row]));
  if (ids.size !== drag.elements.length || selected.size !== ids.size) return null;
  if (drag.elements.some(row => {
    const original = selected.get(row.id)!;
    return !sameCardSize(original, row) || !Number.isFinite(row.x) || !Number.isFinite(row.y);
  })) return null;
  return { moving: bounds(drag.elements), neighbors: cards.filter(row => !ids.has(row.id)) };
}

function adjacent(moving: Bounds, neighbors: readonly BoardSceneElement[], axis: CanvasSnapAxis) {
  const cross = axis === 'x' ? 'y' : 'x';
  const across = range(moving, cross);
  const along = range(moving, axis);
  const ranges = neighbors.filter(row => {
    const other = range(row, cross);
    return other.start < across.end && other.end > across.start;
  }).map(row => range(row, axis));
  const before = ranges.filter(row => row.end <= along.start).sort((a, b) => b.end - a.end)[0];
  const after = ranges.filter(row => row.start >= along.end).sort((a, b) => a.start - b.start)[0];
  return { before, moving: along, after, cross: (across.start + across.end) / 2 };
}

function anchors(row: Bounds, axis: CanvasSnapAxis): readonly number[] {
  const { start, end } = range(row, axis);
  return [start, (start + end) / 2, end];
}

function gridAnchors(grid: CanvasGrid, axis: CanvasSnapAxis, span: number, moving: readonly number[]) {
  if (grid.visible === false) return [];
  // Only nearby square grid lines can snap. Avoid building an array per line on large frames.
  if (grid.kind === 'square') return moving.map(value => {
    const index = Math.min(Math.floor(span / grid.step), Math.max(0, Math.round(value / grid.step)));
    return index * grid.step;
  });
  if (grid.kind !== (axis === 'x' ? 'columns' : 'rows')) return [];
  const track = (span - 2 * grid.margin - (grid.count - 1) * grid.gutter) / grid.count;
  // Resizing can leave a previously valid grid without usable tracks.
  if (track <= 0) return [];
  return Array.from({ length: grid.count }, (_, index) => grid.margin + index * (track + grid.gutter))
    .flatMap(start => [start, start + track]);
}

function screenAnchors(screen: CanvasSnapshot['screens'][number], frame: Bounds, axis: CanvasSnapAxis, moving: readonly number[]) {
  const scale = frame.width / screen.viewportWidth;
  const span = (axis === 'x' ? frame.width : frame.height) / scale;
  const local = moving.map(value => (value - frame[axis]) / scale);
  const grids = (screen.grids ?? []).flatMap(grid => gridAnchors(grid, axis, span, local));
  return [...projectGuideAnchors({ ...frame, viewportWidth: screen.viewportWidth }, screen.guides ?? [], axis),
    ...grids.map(value => frame[axis] + value * scale)];
}

function gapCorrection(moving: Bounds, neighbors: readonly BoardSceneElement[], axis: CanvasSnapAxis, zoom: number): number {
  const { before, moving: span, after } = adjacent(moving, neighbors, axis);
  const gap = before && after ? equalGap({ before, moving: span, after }) : null;
  return gap && Math.abs(gap.delta) <= 5 / zoom ? gap.delta : 0;
}

function dragSnap({ group, board, viewport, port }: {
  group: NonNullable<ReturnType<typeof groupFor>>; board: CanvasSnapshot; viewport: BoardViewport; port: CanvasSnapPort;
}) {
  const screens = new Map(board.screens.map(screen => [screen.id, screen]));
  const lines: DragGuides['lines'][number][] = [];
  const correction = { ...noCorrection };
  for (const axis of axes) {
    const moving = anchors(group.moving, axis);
    const targets = group.neighbors.flatMap(row => {
      const screen = screens.get(row.id);
      return [...anchors(row, axis), ...(screen ? screenAnchors(screen, row, axis, moving) : [])];
    });
    const result = snapAxis(port, { axis, moving, targets, zoom: viewport.zoom });
    const positions = new Set(result.hits.map(hit => targets[hit.targetIndex]!));
    for (const position of positions) lines.push({ axis, position });
    // Edge alignment takes priority over equal spacing on the same axis.
    correction[axis] = positions.size ? result.delta : gapCorrection(group.moving, group.neighbors, axis, viewport.zoom);
  }
  return { correction, lines };
}

function dragGaps(moving: Bounds, neighbors: readonly BoardSceneElement[], port?: CanvasSnapPort): DragGuides['gaps'] {
  return axes.flatMap(axis => {
    const { before, moving: span, after, cross } = adjacent(moving, neighbors, axis);
    const pairs = [[before?.end, span.start], [span.end, after?.start]] as const;
    return pairs.flatMap(([start, end]) => {
      // Touching edges have no visible gap to label.
      if (start === undefined || end === undefined || end <= start) return [];
      const to = { x: 0, y: 0, [axis]: end - start };
      const distance = port?.measure({ from: noCorrection, to }).distance ?? end - start;
      return Number.isFinite(distance) && distance > 0 ? [{ axis, start, end, cross, distance }] : [];
    });
  });
}

function useDragGuides({ board, mode, scene, snap }: {
  board: CanvasSnapshot; mode: BoardCanvasProps['mode']; scene: RefObject<readonly BoardSceneElement[]>; snap?: CanvasSnapPort | undefined;
}) {
  const [guides, setGuides] = useState<DragGuides | null>(null);
  useEffect(() => { setGuides(null); }, [mode]);
  function report(drag: BoardCardDrag | null, port?: CanvasSnapPort) {
    const group = mode === 'editable' && drag ? groupFor(drag, scene.current) : undefined;
    // Clear on release, cancellation or any gesture outside managed-card translation.
    if (!drag || !group) {
      setGuides(null);
      return noCorrection;
    }
    const { viewport } = drag;
    const { correction, lines } = port ? dragSnap({ group, board, viewport, port }) : { correction: noCorrection, lines: [] };
    const moving = { ...group.moving, x: group.moving.x + correction.x, y: group.moving.y + correction.y };
    const next = { viewport, lines, gaps: dragGaps(moving, group.neighbors, port) };
    // Native change notifications can repeat the same geometry during a render.
    setGuides(old => JSON.stringify(old) === JSON.stringify(next) ? old : next);
    return correction;
  }
  return {
    dragGuides: mode === 'editable' ? guides : null,
    adjustCardDrag: snap ? (drag: BoardCardDrag | null) => report(drag, snap) : undefined,
    onCardDrag: (drag: BoardCardDrag | null) => { report(drag); },
  };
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
  const projected = useMemo(() => projectBoard({ board }), [board]);
  const [initialScene] = useState(() => projected);
  const live = useRef(initialScene);
  const drag = useDragGuides({ board, mode: layoutConflict ? 'read-only' : mode, scene: live,
    snap: props.scene.supportsDragAdjustment ? props.snap : undefined });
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
    const local = props.fixedScreenSize ? fixedScreens({ projected, scene: change.scene }) : change.scene;
    const next = reconcileBoard({ previous: projected, next: projected, local });
    const changed = JSON.stringify(live.current) !== JSON.stringify(next);
    live.current = next;
    if (next !== change.scene) controller?.replaceScene({ scene: next });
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
  return { initialScene, viewport, onConnect, onChange, selectedIds, layoutConflict, handle, ...drag };
}
