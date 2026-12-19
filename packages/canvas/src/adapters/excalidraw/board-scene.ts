import { CaptureUpdateAction, convertToExcalidrawElements, newElementWith, restoreElements } from '@excalidraw/excalidraw';
import type { BoardSceneElement, BoardViewport } from '../../board/ports.js';
import { sceneLink } from './board-visual-links.js';
import type { AppState, ExcalidrawImperativeAPI, OrderedExcalidrawElement } from './types.js';

type Element = OrderedExcalidrawElement;
type Skeleton = NonNullable<Parameters<typeof convertToExcalidrawElements>[0]>[number];

function skeleton({ kind, id, x, y, width, height }: BoardSceneElement): Skeleton {
  const rect = { id, x, y, width, height };
  if (kind === 'arrow') return { ...rect, type: 'arrow', points: [[0, 0], [width, height]] as never, endArrowhead: 'arrow' };
  if (kind === 'box') return { ...rect, type: 'rectangle', strokeStyle: 'dashed' };
  return { ...rect, type: 'rectangle', strokeColor: 'transparent', backgroundColor: 'transparent' };
}

function convert(row: BoardSceneElement, overlay: boolean): Element {
  if (row.drawing) {
    // Restore applies the vendor's migrations/defaults before a persisted sketch re-enters the engine.
    return restoreElements([row.drawing] as never, null)[0] as Element;
  }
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
      return { ...geometry(row), kind: 'drawing', drawing: row };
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

function matches({ row, old, overlay }: { row: BoardSceneElement; old: Element; overlay: boolean }): boolean {
  if (row.drawing) return row.drawing === old || JSON.stringify(row.drawing) === JSON.stringify(old);
  const type = projectedType({ kind: row.kind, overlay });
  return old.type === type && old.x === row.x && old.y === row.y && old.width === row.width && old.height === row.height;
}

export function replaceBoardElements({ api, scene, overlay = false, dragging = false }: {
  overlay?: boolean;
  dragging?: boolean;
  api: ExcalidrawImperativeAPI; scene: readonly BoardSceneElement[];
}): void {
  const original = api.getSceneElementsIncludingDeleted();
  const current = new Map(original.map(row => [row.id, row]));
  const elements = scene.map(row => {
    const old = current.get(row.id);
    if (old && !old.isDeleted && matches({ row, old, overlay })) return old;
    // Keep native element metadata and let pointer-up commit the entire gesture.
    if (dragging && old && !old.isDeleted) {
      const { x, y, width, height } = row;
      return newElementWith(old, { x, y, width, height });
    }
    return updatedElement({ fresh: convert(row, overlay), old });
  });
  const nextIds = new Set(elements.map(row => row.id));
  const deleted = [...current.values()].filter(row => !nextIds.has(row.id))
    .map(row => row.isDeleted ? row : { ...row, isDeleted: true, version: row.version + 1 });
  const next = [...elements, ...deleted];
  if (next.length === original.length && next.every((row, index) => row === original[index])) return;
  api.updateScene({ elements: next, captureUpdate: dragging ? CaptureUpdateAction.EVENTUALLY : CaptureUpdateAction.NEVER });
}

export function boardViewport(state: Pick<AppState, 'scrollX' | 'scrollY' | 'zoom'>): BoardViewport {
  return { x: state.scrollX, y: state.scrollY, zoom: state.zoom.value };
}
