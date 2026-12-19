import type { CanvasArtifact, CanvasMime, CanvasSnapshot } from '../contracts.js';
import type { CanvasSignal, CanvasTurn, DesignCanvasDependencies } from '../ports.js';
import { id, invalid, revision, type Input } from './input.js';
import { screenById } from './screen.js';

export async function readBoard({ dependencies, boardId }: {
  dependencies: DesignCanvasDependencies; boardId: string;
}): Promise<CanvasSnapshot> {
  const board = await dependencies.store.read({ boardId });
  if (!board) invalid('The design board was not found.');
  return board;
}

export function assertRevision({ board, expected }: { board: CanvasSnapshot; expected: number }): void {
  if (board.revision !== expected) invalid('The design board changed. Read its current revision before trying again.');
}

export async function assertPinned({ dependencies, board, signal }: {
  dependencies: DesignCanvasDependencies; board: CanvasSnapshot; signal: CanvasSignal;
}): Promise<void> {
  signal.throwIfAborted();
  const current = await readBoard({ dependencies, boardId: board.id });
  signal.throwIfAborted();
  assertRevision({ board: current, expected: board.revision });
}

function validGeometry(geometry: NonNullable<CanvasArtifact['geometry']>): boolean {
  const { x, y, width, height, scale, truncated } = geometry;
  return x === 0 && y === 0 && positive([width, height, scale]) && typeof truncated === 'boolean';
}

function positive(values: readonly number[]): boolean {
  return values.every(value => Number.isFinite(value) && value > 0);
}

type RenderFormat = 'png' | 'pdf' | 'svg';

const RENDER_MIME: Readonly<Record<RenderFormat, CanvasMime>> = {
  png: 'image/png',
  pdf: 'application/pdf',
  svg: 'image/svg+xml',
};

type RenderArgs = {
  dependencies: DesignCanvasDependencies;
  board: CanvasSnapshot;
  turn: CanvasTurn;
  input: Input;
  signal: CanvasSignal;
  format: RenderFormat;
  fullPage: boolean;
};

function formatResult({ format, fullPage, result }: {
  format: RenderArgs['format']; fullPage: boolean; result: Awaited<ReturnType<NonNullable<DesignCanvasDependencies['render']>['render']>>;
}): Pick<CanvasArtifact, 'mime' | 'geometry'> {
  const mime = RENDER_MIME[format];
  if (result.mime !== mime) invalid(`The host returned ${result.mime} for the ${format.toUpperCase()} export. Expected ${mime}.`);
  if (!result.bytes.length) invalid(`The host returned empty ${mime} bytes for the ${format.toUpperCase()} export.`);
  if (fullPage && (!result.geometry || !validGeometry(result.geometry))) invalid('The host did not report valid full-page capture geometry.');
  return { mime, ...(result.geometry ? { geometry: result.geometry } : {}) };
}

export async function exportArtifact(required: RenderArgs): Promise<CanvasArtifact> {
  const { dependencies, board, turn, input, signal, format, fullPage } = required;
  const { render, output } = dependencies;
  if (!render || !output) invalid('This host has not configured design export.');
  assertRevision({ board, expected: revision(input) });
  const screen = captureScreen({ board, input });
  signal.throwIfAborted();
  const result = await render.render({ board, principal: turn.principal, ...screen, format, fullPage }, { signal });
  const metadata = formatResult({ format, fullPage, result });
  await assertPinned(required);
  const ref = await output.put({ bytes: result.bytes, mime: metadata.mime, principal: turn.principal, boardId: board.id, revision: board.revision }, { signal });
  await assertPinned(required);
  return { ref, revision: board.revision, ...metadata };
}

function captureScreen({ board, input }: { board: CanvasSnapshot; input: Input }): { screenId?: string } {
  if (input.screenId === undefined) return {};
  const screenId = id(input, 'screenId');
  screenById({ board, screenId });
  return { screenId };
}
