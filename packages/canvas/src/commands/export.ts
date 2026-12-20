import { isAbortError } from '@jini-ai/core/text';
import type { CanvasArtifact, CanvasMime, CanvasSnapshot } from '../contracts.js';
import type { CanvasOutputPort, CanvasSignal, CanvasTurn, DesignCanvasDependencies } from '../ports.js';
import { CanvasInputError, diagnosticLabel, id, rejectInput, revision, type Input } from './input.js';
import { screenById } from './screen.js';

export async function readBoard({ dependencies, boardId, signal }: {
  dependencies: DesignCanvasDependencies; boardId: string; signal?: CanvasSignal;
}): Promise<CanvasSnapshot> {
  signal?.throwIfAborted();
  const board = await dependencies.store.read({ boardId });
  // A lookup may resolve after cancellation, including with a missing board.
  signal?.throwIfAborted();
  if (!board) rejectInput('canvas.board.missing', `The design board was not found. Board ${diagnosticLabel(boardId)} was not found.`);
  return board;
}

export function assertRevision({ board, expected }: { board: CanvasSnapshot; expected: number }): void {
  if (board.revision !== expected) rejectInput('canvas.revision.stale', `The design board changed. Read its current revision before trying again. Board ${diagnosticLabel(board.id)} changed. Read its revision again.`);
}

export async function assertPinned({ dependencies, board, signal }: {
  dependencies: DesignCanvasDependencies; board: CanvasSnapshot; signal: CanvasSignal;
}): Promise<void> {
  const current = await readBoard({ dependencies, boardId: board.id, signal });
  assertRevision({ board: current, expected: board.revision });
}

function validGeometry(geometry: NonNullable<CanvasArtifact['geometry']>): boolean {
  const { x, y, width, height, scale, truncated } = geometry;
  return x === 0 && y === 0 && positive([width, height, scale]) && typeof truncated === 'boolean';
}

function positive(values: readonly number[]): boolean {
  return values.every(value => Number.isFinite(value) && value > 0);
}

type ExportArgs = {
  dependencies: DesignCanvasDependencies;
  board: CanvasSnapshot;
  turn: CanvasTurn;
  input: Input;
  signal: CanvasSignal;
};

type RenderArgs = ExportArgs & {
  format: 'png' | 'pdf';
  fullPage: boolean;
};

class CanvasExportPortError extends Error {
  constructor(readonly code: 'canvas.port.invalid' | 'canvas.port.failed' | 'canvas.export.mime' | 'canvas.export.bytes', message: string, options?: ErrorOptions) {
    super(`${message} Details: ${code}`, options);
  }
}

async function callExportPort<T>({ port, operation, signal, work, preserveInputError = false }: {
  port: 'render' | 'output'; operation: string; signal: CanvasSignal; work: () => Promise<T>; preserveInputError?: boolean;
}): Promise<T> {
  try {
    return await work();
  } catch (cause) {
    // A cancelled adapter may reject with a transport error instead of the signal's reason.
    signal.throwIfAborted();
    if (isAbortError({ error: cause })) throw cause;
    // The stock SVG adapter uses bounded, coded input diagnostics for unsupported screens.
    if (preserveInputError && cause instanceof CanvasInputError) throw cause;
    throw new CanvasExportPortError('canvas.port.failed', `${port} could not complete ${operation}.`, { cause });
  }
}

function formatResult({ format, fullPage, result }: {
  format: RenderArgs['format']; fullPage: boolean; result: Awaited<ReturnType<NonNullable<DesignCanvasDependencies['render']>['render']>>;
}): Pick<CanvasArtifact, 'mime' | 'geometry'> {
  const mime: CanvasMime = format === 'png' ? 'image/png' : 'application/pdf';
  if (result.mime !== mime || !result.bytes.length) {
    throw new CanvasExportPortError('canvas.port.invalid', 'The host returned no valid artifact in the requested format. render returned invalid artifact MIME or bytes.');
  }
  if (fullPage && (!result.geometry || !validGeometry(result.geometry))) {
    throw new CanvasExportPortError('canvas.port.invalid', 'The host did not report valid full-page capture geometry. render returned invalid geometry.');
  }
  return { mime, ...(result.geometry ? { geometry: result.geometry } : {}) };
}

export async function exportArtifact(required: RenderArgs): Promise<CanvasArtifact> {
  const { dependencies, board, turn, input, signal, format, fullPage } = required;
  const { render, output } = dependencies;
  if (!render || !output) rejectInput('canvas.port.missing', `This host has not configured design export. Bind ${render ? 'output' : 'render'} to use design export.`);
  assertRevision({ board, expected: revision(input) });
  const screen = captureScreen({ board, input });
  signal.throwIfAborted();
  const result = await callExportPort({ port: 'render', operation: 'design export', signal,
    work: () => render.render({ board, principal: turn.principal, ...screen, format, fullPage }, { signal }),
  });
  signal.throwIfAborted();
  const metadata = formatResult({ format, fullPage, result });
  const ref = await publishArtifact({ ...required, output, bytes: result.bytes, mime: metadata.mime });
  return { ref, revision: board.revision, ...metadata };
}

async function publishArtifact(required: ExportArgs & {
  output: CanvasOutputPort; bytes: Uint8Array; mime: CanvasMime;
}): Promise<string> {
  const { board, turn, signal, output, bytes, mime } = required;
  await assertPinned(required);
  const ref = await callExportPort({ port: 'output', operation: 'design export', signal,
    work: () => output.put({ bytes, mime, principal: turn.principal, boardId: board.id, revision: board.revision }, { signal }),
  });
  // An output write can complete after another turn changes the board. Withhold that reference.
  await assertPinned(required);
  return ref;
}

const svgMime = 'image/svg+xml';
const maxSvgBytes = 8_388_608;

function isSvgByteArray(value: unknown): value is Uint8Array {
  // Renderer bytes can come from another realm. Read the intrinsic typed-array tag so
  // cross-realm Uint8Arrays pass and a value's own Symbol.toStringTag cannot spoof the type.
  const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
  const tag = Object.getOwnPropertyDescriptor(typedArray, Symbol.toStringTag)!.get!;
  return tag.call(value) === 'Uint8Array';
}

function svgBytes(result: { mime: unknown; bytes: unknown } | null | undefined): Uint8Array {
  // A host adapter can violate its declared return type. Gate publishing on both MIME and bytes.
  if (result?.mime !== svgMime) {
    throw new CanvasExportPortError('canvas.export.mime', 'Expected image/svg+xml from the renderer.');
  }
  const { bytes } = result;
  if (!isSvgByteArray(bytes) || bytes.byteLength === 0 || bytes.byteLength > maxSvgBytes) {
    throw new CanvasExportPortError('canvas.export.bytes', 'SVG must contain 1–8388608 bytes.');
  }
  return bytes;
}

export async function exportSvg(required: ExportArgs): Promise<CanvasArtifact & { mime: typeof svgMime }> {
  const { dependencies, board, turn, input, signal } = required;
  const { render, output } = dependencies;
  // Keep the handler fail-closed if a host withdraws a port after registration.
  if (typeof render?.renderSvg !== 'function') rejectInput('canvas.port.missing', 'Bind renderSvg to use screen snapshot SVG export.');
  if (!output) rejectInput('canvas.port.missing', 'Bind output to use screen snapshot SVG export.');
  assertRevision({ board, expected: revision(input) });
  const screenId = id(input, 'screenId');
  screenById({ board, screenId });
  signal.throwIfAborted();
  const renderSvg = render.renderSvg;
  const result = await callExportPort({ port: 'render', operation: 'screen snapshot SVG export', signal, preserveInputError: true,
    work: () => renderSvg.call(render, { board, principal: turn.principal, screenId }, { signal }),
  });
  signal.throwIfAborted();
  const ref = await publishArtifact({ ...required, output, bytes: svgBytes(result), mime: svgMime });
  return { ref, revision: board.revision, mime: svgMime };
}

function captureScreen({ board, input }: { board: CanvasSnapshot; input: Input }): { screenId?: string } {
  if (input.screenId === undefined) return {};
  const screenId = id(input, 'screenId');
  screenById({ board, screenId });
  return { screenId };
}
