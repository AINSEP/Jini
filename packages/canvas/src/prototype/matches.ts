import { offlineScreenDocument } from '../board/ScreenFrame.js';
import type { CanvasScreen } from '../contracts.js';
import { measuredBoxes, type HitBox } from './playback.js';
import type { CanvasTransitionMatch, PrototypeMeasureRequest, PrototypePlayerProps } from './ports.js';

const maxMatches = 8;
const handleAttribute = 'data-agent-element';

type PreviewSource = Omit<PrototypeMeasureRequest, 'handles' | 'signal'>;

export interface SharedRegions {
  readonly matches: readonly CanvasTransitionMatch[];
  readonly sourceDocument: string;
  readonly destinationDocument: string;
}

function previewSource(props: PrototypePlayerProps, screen: CanvasScreen): PreviewSource {
  return {
    screen,
    body: props.documents.resolveDocument({ board: props.board, screen }),
    viewport: { width: screen.viewportWidth, height: screen.height / (screen.width / screen.viewportWidth) },
  };
}

function handleCounts(document: Document, body: string): Map<string, number> {
  // Template contents stay inert while decoding handle values with the browser's HTML parser.
  const template = document.createElement('template');
  template.innerHTML = body;
  const counts = new Map<string, number>();
  for (const element of template.content.querySelectorAll(`[${handleAttribute}]`)) {
    const handle = element.getAttribute(handleAttribute)!;
    counts.set(handle, (counts.get(handle) ?? 0) + 1);
  }
  return counts;
}

function sharedHandles(document: Document, from: string, to: string): string[] {
  const source = handleCounts(document, from);
  const destination = handleCounts(document, to);
  const handles = [...source.keys()].filter(handle => destination.has(handle));
  // Any ambiguous shared identity makes the entire transition dissolve.
  if (handles.length > maxMatches || handles.some(handle => source.get(handle) !== 1 || destination.get(handle) !== 1)) {
    return [];
  }
  return handles;
}

function overlaps(a: HitBox, b: HitBox): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function fits(box: HitBox, viewport: PreviewSource['viewport']): boolean {
  return box.x >= 0 && box.y >= 0 && box.width > 0 && box.height > 0
    && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height;
}

function canClip(boxes: readonly HitBox[], viewport: PreviewSource['viewport']): boolean {
  return boxes.every((box, index) => fits(box, viewport)
    && boxes.slice(0, index).every(other => !overlaps(box, other)));
}

async function measureRegions(
  props: PrototypePlayerProps, from: PreviewSource, to: PreviewSource, handles: string[], signal: AbortSignal,
): Promise<SharedRegions | undefined> {
  const [oldRows, newRows] = await Promise.all([
    props.measure({ ...from, handles, signal }), props.measure({ ...to, handles, signal }),
  ]);
  const oldBoxes = measuredBoxes(handles, oldRows);
  const newBoxes = measuredBoxes(handles, newRows);
  // Clipped, invisible, overlapping or invalid geometry cannot be isolated reliably.
  if (signal.aborted || !oldBoxes || !newBoxes
    || !canClip([...oldBoxes.values()], from.viewport) || !canClip([...newBoxes.values()], to.viewport)) return undefined;
  return {
    matches: handles.map(handle => ({ from: oldBoxes.get(handle)!, to: newBoxes.get(handle)! })),
    sourceDocument: offlineScreenDocument({ body: from.body, viewportWidth: from.viewport.width }),
    destinationDocument: offlineScreenDocument({ body: to.body, viewportWidth: to.viewport.width }),
  };
}

export async function prepareMatches(
  props: PrototypePlayerProps, document: Document, from: CanvasScreen, to: CanvasScreen, signal: AbortSignal,
): Promise<SharedRegions | undefined> {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(300)]);
  let stop!: () => void;
  const cancelled = new Promise<undefined>(resolve => { stop = () => resolve(undefined); });
  bounded.addEventListener('abort', stop, { once: true });
  try {
    if (bounded.aborted) return undefined;
    const source = previewSource(props, from);
    const destination = previewSource(props, to);
    const handles = sharedHandles(document, source.body, destination.body);
    // Screens with no unambiguous shared handles still use the regular dissolve.
    if (!handles.length) return undefined;
    return await Promise.race([measureRegions(props, source, destination, handles, bounded), cancelled]);
  } catch {
    // Optional transition geometry must never prevent navigation.
    return undefined;
  } finally {
    bounded.removeEventListener('abort', stop);
  }
}
