import { CaptureUpdateAction, convertToExcalidrawElements, restoreElements } from '@excalidraw/excalidraw';
import type { BoardSceneElement, BoardViewport } from '../../board/ports.js';
import { sceneLink } from '../../board-visual-links.js';
import type { AppState, ExcalidrawImperativeAPI, OrderedExcalidrawElement } from './types.js';

type Element = OrderedExcalidrawElement;
type Skeleton = NonNullable<Parameters<typeof convertToExcalidrawElements>[0]>[number];

function skeleton({ kind, id, x, y, width, height }: BoardSceneElement): Skeleton {
  const rect = { id, x, y, width, height };
  if (kind === 'arrow') return { ...rect, type: 'arrow', points: [[0, 0], [width, height]] as never, endArrowhead: 'arrow' };
  if (kind === 'box') return { ...rect, type: 'rectangle', strokeStyle: 'dashed' };
  return { ...rect, type: 'rectangle', strokeColor: 'transparent', backgroundColor: 'transparent' };
}

function convert(row: BoardSceneElement): Element {
  if (row.drawing) {
    // Restore applies the vendor's migrations/defaults before a persisted sketch re-enters the engine.
    return restoreElements([row.drawing] as never, null)[0] as Element;
  }
  const [element] = convertToExcalidrawElements([skeleton(row)], { regenerateIds: false });
  // Managed notes use fixed card geometry; the engine remeasures text elements on mount.
  if (row.kind === 'arrow' || row.kind === 'box') return { ...element, width: row.width, height: row.height } as Element;
  return { ...element, type: 'embeddable', link: sceneLink({ id: row.id }) } as Element;
}

export function boardElements(scene: readonly BoardSceneElement[]): readonly Element[] {
  return scene.map(convert);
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

function updatedElement({ fresh, old, unchanged }: { fresh: Element; old: Element | undefined; unchanged: boolean }): Element {
  if (!old) return fresh;
  if (unchanged && !old.isDeleted) return old;
  // An authoritative update must redraw a formerly deleted or newer local engine version.
  return { ...fresh, index: old.index, version: Math.max(old.version + 1, fresh.version), versionNonce: (old.versionNonce + 1) % 2 ** 31 };
}

export function replaceBoardElements({ api, scene }: {
  api: ExcalidrawImperativeAPI; scene: readonly BoardSceneElement[];
}): void {
  const current = new Map(api.getSceneElementsIncludingDeleted().map(row => [row.id, row]));
  const elements = scene.map(row => {
    const old = current.get(row.id);
    return updatedElement({ fresh: convert(row), old, unchanged: row.drawing === old });
  });
  const nextIds = new Set(elements.map(row => row.id));
  const deleted = [...current.values()].filter(row => !nextIds.has(row.id))
    .map(row => row.isDeleted ? row : { ...row, isDeleted: true, version: row.version + 1 });
  api.updateScene({ elements: [...elements, ...deleted], captureUpdate: CaptureUpdateAction.NEVER });
}

export function boardViewport(state: Pick<AppState, 'scrollX' | 'scrollY' | 'zoom'>): BoardViewport {
  return { x: state.scrollX, y: state.scrollY, zoom: state.zoom.value };
}
