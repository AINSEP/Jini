import { canonicalJson } from '@jini-ai/core/records';
import { CaptureUpdateAction, convertToExcalidrawElements, restoreElements } from '@excalidraw/excalidraw';
import type { BoardCardDrag, BoardSceneElement, BoardViewport } from '../../board/ports.js';
import { sceneLink } from './board-visual-links.js';
import type { AppState, ExcalidrawImperativeAPI, OrderedExcalidrawElement } from './types.js';

type Element = OrderedExcalidrawElement;
// Only these managed elements have DOM content. Native marks and drawings stay on the engine canvas.
const cardKinds: ReadonlySet<BoardSceneElement['kind']> = new Set(['screen', 'note', 'image', 'vector']);

export function isBoardCard(row: BoardSceneElement): boolean {
  return cardKinds.has(row.kind);
}

type Skeleton = NonNullable<Parameters<typeof convertToExcalidrawElements>[0]>[number];

function skeleton({ kind, id, x, y, width, height }: BoardSceneElement): Skeleton {
  const rect = { id, x, y, width, height };
  if (kind === 'arrow') return { ...rect, type: 'arrow', points: [[0, 0], [width, height]] as never, endArrowhead: 'arrow' };
  if (kind === 'box') return { ...rect, type: 'rectangle', strokeStyle: 'dashed' };
  return { ...rect, type: 'rectangle', strokeColor: 'transparent', backgroundColor: 'transparent' };
}

function restoreDrawing(drawing: NonNullable<BoardSceneElement['drawing']>): Element {
  // Restore applies the vendor's migrations/defaults before a persisted sketch re-enters the engine.
  return restoreElements([drawing] as never, null)[0] as Element;
}

function convert(row: BoardSceneElement, overlay: boolean): Element {
  if (row.drawing) return restoreDrawing(row.drawing);
  const [element] = convertToExcalidrawElements([skeleton(row)], { regenerateIds: false });
  // Managed notes use fixed card geometry; the engine remeasures text elements on mount.
  if (row.kind === 'arrow' || row.kind === 'box') return { ...element, width: row.width, height: row.height } as Element;
  // A filled (nearly transparent) rectangle retains interior drag hit testing. Host
  // cards drawn in the DOM overlay need no synthetic URL or canvas-drawn link badge.
  if (overlay) return { ...element, backgroundColor: '#ffffff01', fillStyle: 'solid' } as Element;
  return { ...element, type: 'embeddable', link: sceneLink({ id: row.id }) } as Element;
}

export function boardElements(scene: readonly BoardSceneElement[], { overlay = false } = {}): readonly Element[] {
  return scene.map(row => convert(row, overlay));
}

function geometry({ id, x, y, width, height }: Element): Pick<BoardSceneElement, 'id' | 'x' | 'y' | 'width' | 'height'> {
  return { id, x, y, width, height };
}

export function fromBoardElements({ elements, known }: {
  elements: readonly Element[]; known: ReadonlyMap<string, BoardSceneElement>;
}): readonly BoardSceneElement[] {
  return elements.filter(row => !row.isDeleted && (row.type !== 'embeddable' || known.has(row.id)))
    .map(row => {
      const original = known.get(row.id);
      if (original && original.kind !== 'drawing') return { ...original, ...geometry(row) };
      const saved = original?.drawing;
      // Loading a saved stroke can fill in Excalidraw defaults without a user edit.
      const drawing = saved && matchesDrawing(saved, row) ? saved : row;
      return { ...geometry(row), kind: 'drawing', drawing };
    });
}

function updatedElement({ fresh, old }: { fresh: Element; old: Element | undefined }): Element {
  if (!old) return fresh;
  // An authoritative update must redraw a formerly deleted or newer local engine version.
  return { ...fresh, index: old.index, version: Math.max(old.version + 1, fresh.version), versionNonce: (old.versionNonce + 1) % 2 ** 31 };
}

function projectedType({ kind, overlay }: { kind: BoardSceneElement['kind']; overlay: boolean }) {
  if (kind === 'arrow') return 'arrow';
  return kind === 'box' || overlay ? 'rectangle' : 'embeddable';
}

function matchesDrawing(saved: NonNullable<BoardSceneElement['drawing']>, live: Element): boolean {
  if (saved === live) return true;
  // A new engine version can represent a real edit, even at the same position.
  if (saved.version !== live.version || saved.versionNonce !== live.versionNonce) return false;
  const snapshot = canonicalDrawing(live);
  return canonicalDrawing(saved) === snapshot || canonicalDrawing(restoreDrawing(saved)) === snapshot;
}

function canonicalDrawing(drawing: NonNullable<BoardSceneElement['drawing']>): string {
  // Excalidraw can reorder properties on reload. Compare the persisted JSON values before deciding to save.
  return canonicalJson({ value: JSON.parse(JSON.stringify(drawing)) });
}

function matches({ row, old, overlay }: { row: BoardSceneElement; old: Element; overlay: boolean }): boolean {
  if (row.drawing) return matchesDrawing(row.drawing, old);
  const type = projectedType({ kind: row.kind, overlay });
  return old.type === type && old.x === row.x && old.y === row.y && old.width === row.width && old.height === row.height;
}

export function replaceBoardElements({ api, scene, overlay = false }: {
  overlay?: boolean;
  api: ExcalidrawImperativeAPI; scene: readonly BoardSceneElement[];
}): void {
  const original = api.getSceneElementsIncludingDeleted();
  const current = new Map(original.map(row => [row.id, row]));
  const elements = scene.map(row => {
    const old = current.get(row.id);
    if (old && !old.isDeleted && matches({ row, old, overlay })) return old;
    return updatedElement({ fresh: convert(row, overlay), old });
  });
  const nextIds = new Set(elements.map(row => row.id));
  const deleted = [...current.values()].filter(row => !nextIds.has(row.id))
    .map(row => row.isDeleted ? row : { ...row, isDeleted: true, version: row.version + 1 });
  const next = [...elements, ...deleted];
  if (next.length === original.length && next.every((row, index) => row === original[index])) return;
  api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
}

export function boardViewport(state: Pick<AppState, 'scrollX' | 'scrollY' | 'zoom'>): BoardViewport {
  return { x: state.scrollX, y: state.scrollY, zoom: state.zoom.value };
}

export function nativeCardDrag(scene: readonly BoardSceneElement[], state: AppState): BoardCardDrag | null {
  // Excalidraw owns the drag and snapping. Ignore its other selection transforms.
  if (!state.objectsSnapModeEnabled || !state.selectedElementsAreBeingDragged) return null;
  if (state.isResizing || state.isRotating) return null;
  // Managed IDs can share names with properties on the selection map's prototype.
  const elements = scene.filter(({ id }) => Object.hasOwn(state.selectedElementIds, id) && state.selectedElementIds[id]);
  return { kind: 'move', elements, viewport: boardViewport(state) };
}
