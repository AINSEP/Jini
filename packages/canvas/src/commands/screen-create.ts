import type { CanvasHotspot, CanvasScreen, CanvasSnapshot } from '../contracts.js';
import type { CanvasHtmlPort } from '../ports.js';
import { boardArrangement, type BoardArrangement } from './board.js';
import { id, invalid, number, string, type Input } from './input.js';
import type { Mutation } from './mutations.js';
import { elementsFor, screenById } from './screen.js';

export interface ScreenEdit {
  readonly board: CanvasSnapshot;
  readonly output: Readonly<Record<string, unknown>>;
}

const DEFAULT_VIEWPORT_WIDTH = 800;
const DEFAULT_SCREEN_HEIGHT = 600;
const SCREEN_GAP = 50;
const MAX_EXPLORE_COPIES = 6;
const ID_BASE_LIMIT = 240;

function invalidScreen(message: string, code: string): never {
  invalid(`${message} Details: ${code}`);
}

function flag(input: Input, key: string): boolean {
  const value = input[key];
  if (value === undefined) return false;
  if (typeof value !== 'boolean') invalid(`Expected true or false for ${key}.`);
  return value;
}

function viewportWidth(input: Input): number {
  return input.viewportWidth === undefined
    ? DEFAULT_VIEWPORT_WIDTH
    : number(input, 'viewportWidth', { min: 240, max: 4096, integer: true });
}

function idBase(value: string): string {
  const cleaned = value.toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, ID_BASE_LIMIT);
  return cleaned || 'screen';
}

function uniqueId({ taken, base }: { taken: ReadonlySet<string>; base: string }): string {
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

// Inherit omitted dimensions while keeping explicit input available for validation.
export function placementDimensions(input: Input, fallback?: BoardArrangement) {
  const scale = input.scale === undefined ? fallback?.scale : input.scale;
  const width = input.width === undefined ? fallback?.width : input.width;
  const height = input.height === undefined ? fallback?.height : input.height;
  return {
    ...(scale === undefined ? {} : { scale }),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
  };
}

function placement({ id: screenId, input, fallback }: {
  id: string; input: Input; fallback?: BoardArrangement;
}): BoardArrangement {
  const hasX = input.x !== undefined;
  const hasY = input.y !== undefined;
  if (hasX !== hasY) invalidScreen('Supply both x and y to place a screen, or neither to use its default position.', 'canvas.screen.position-pair');
  const x = hasX ? input.x : fallback?.x;
  const y = hasY ? input.y : fallback?.y;
  return boardArrangement({ id: screenId, x, y, ...placementDimensions(input, fallback) });
}

function boardIds(board: CanvasSnapshot): ReadonlySet<string> {
  return new Set([...board.screens, ...board.items, ...board.drawing].map(row => row.id));
}

function scaledWidth(screen: CanvasScreen): number {
  return screen.width * (screen.scale ?? 1);
}

function freeX(board: CanvasSnapshot, source: CanvasScreen, copy: CanvasScreen): number {
  let x = source.x + scaledWidth(source) + SCREEN_GAP;
  const width = scaledWidth(copy);
  for (const row of [...board.screens].sort((a, b) => a.x - b.x)) {
    if (x + width + SCREEN_GAP <= row.x) break;
    x = Math.max(x, row.x + scaledWidth(row) + SCREEN_GAP);
  }
  return x;
}

interface ScreenCopy {
  readonly board: CanvasSnapshot;
  readonly screenId: string;
}

function copyHotspots({ board, source, screenId, retarget }: {
  board: CanvasSnapshot; source: CanvasScreen; screenId: string; retarget: boolean;
}): readonly CanvasHotspot[] {
  const owned = board.hotspots.filter(row => row.screenId === source.id);
  if (owned.length === 0) return board.hotspots;
  const taken = new Set(board.hotspots.map(row => row.id));
  const copies = owned.map((row): CanvasHotspot => {
    const hotspotId = uniqueId({ taken, base: `${idBase(row.id)}-copy` });
    taken.add(hotspotId);
    const targetId = retarget && row.targetId === source.id ? screenId : row.targetId;
    return { ...row, id: hotspotId, screenId, ...(targetId === undefined ? {} : { targetId }) };
  });
  return [...board.hotspots, ...copies];
}

function copyScreen({ board, source, input, html, base, title, copyLinks }: {
  board: CanvasSnapshot; source: CanvasScreen; input: Input; html: CanvasHtmlPort;
  base: string; title?: string | undefined; copyLinks: boolean;
}): ScreenCopy {
  const screenId = uniqueId({ taken: boardIds(board), base });
  const frame = placement({ id: screenId, input, fallback: source });
  const copy: CanvasScreen = {
    ...source, ...frame,
    ...(title === undefined ? {} : { title }),
  };
  const screen = input.x === undefined
    ? { ...copy, ...boardArrangement({ ...frame, x: freeX(board, source, copy) }) }
    : copy;
  elementsFor({ screen, html });
  const hotspots = copyLinks
    ? copyHotspots({ board, source, screenId, retarget: flag(input, 'retargetHotspots') })
    : board.hotspots;
  const bindings = board.instances.filter(row => row.screenId === source.id).map(row => ({ ...row, screenId }));
  const instances = [...board.instances, ...bindings];
  return { board: { ...board, screens: [...board.screens, screen], hotspots, instances }, screenId };
}

export function createScreen({ board, input, html }: Mutation): ScreenEdit {
  const title = input.title === undefined ? undefined : string(input, 'title');
  const screenId = uniqueId({ taken: boardIds(board), base: idBase(title ?? 'screen') });
  const viewport = viewportWidth(input);
  const frame = placement({ id: screenId, input });
  const screen: CanvasScreen = {
    id: screenId, html: string(input, 'html'), viewportWidth: viewport,
    width: frame.width ?? viewport, height: frame.height ?? DEFAULT_SCREEN_HEIGHT,
    x: frame.x, y: frame.y,
    ...(frame.scale === undefined ? {} : { scale: frame.scale }),
    ...(title === undefined ? {} : { title }),
    ...(input.css === undefined ? {} : { css: string(input, 'css') }),
  };
  elementsFor({ screen, html });
  return { board: { ...board, screens: [...board.screens, screen] }, output: { screenId } };
}

export function duplicateScreen({ board, input, html }: Mutation): ScreenEdit {
  const source = screenById({ board, screenId: id(input, 'screenId') });
  const copy = copyScreen({
    board, source, input, html, copyLinks: true,
    title: input.title === undefined ? undefined : string(input, 'title'),
    base: `${idBase(source.id)}-copy`,
  });
  return { board: copy.board, output: { screenId: copy.screenId } };
}

export function exploreScreen({ board, input, html }: Mutation): ScreenEdit {
  const source = screenById({ board, screenId: id(input, 'screenId') });
  const count = number(input, 'count', { min: 1, max: MAX_EXPLORE_COPIES, integer: true });
  let current = board;
  const screenIds: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const copy = copyScreen({
      board: current, source, input: {}, html,
      base: `${idBase(source.id)}-v${index + 1}`,
      title: source.title === undefined ? undefined : `${source.title} ${index + 1}`,
      copyLinks: false,
    });
    current = copy.board;
    screenIds.push(copy.screenId);
  }
  return { board: current, output: { screenIds } };
}

export function removeScreen({ board, input }: Mutation): ScreenEdit {
  const screen = screenById({ board, screenId: id(input, 'screenId') });
  const screens = board.screens.filter(row => row.id !== screen.id);
  const hotspots = board.hotspots.filter(row => row.screenId !== screen.id && row.targetId !== screen.id);
  const instances = board.instances.filter(row => row.screenId !== screen.id);
  const { startScreenId, ...rest } = board;
  const start = startScreenId === screen.id ? screens[0]?.id : startScreenId;
  const next: CanvasSnapshot = {
    ...rest, screens, hotspots, instances,
    ...(start === undefined ? {} : { startScreenId: start }),
  };
  return { board: next, output: {} };
}
