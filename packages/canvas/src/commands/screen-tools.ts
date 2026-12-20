import { isAbortError } from '@jini-ai/core/text';
import type { CanvasHotspot, CanvasPosition, CanvasScreen, CanvasSnapshot } from '../contracts.js';
import type { CanvasHtmlPort } from '../ports.js';
import { copyCanvasValue } from '../store-records.js';
import { positionBesideScreen } from './board.js';
import { CanvasInputError, choice, diagnosticLabel, number, rejectInput, string, type Input } from './input.js';
import { assertComponentEdit, elementsFor } from './screen.js';
import { appendScreen, frameFields, planRemoveScreen, position, reserveCanvasId, screenRoom, selectScreen } from './screen-plans.js';

type PlanInput = { board: CanvasSnapshot; input: Input; html: CanvasHtmlPort; newId: () => string };

function callScreenPort<T>(port: string, operation: string, work: () => T): T {
  try {
    return work();
  } catch (cause) {
    // Preserve input diagnostics and cancellation while keeping adapter exceptions private.
    if (cause instanceof CanvasInputError || isAbortError({ error: cause })) throw cause;
    const code = 'canvas.port.failed';
    const message = port + ' could not complete ' + operation + '. Details: ' + code;
    throw Object.assign(new Error(message, { cause }), { code });
  }
}

function explicitPosition(input: Input): CanvasPosition | undefined {
  // A single coordinate would silently move the card onto a different row or column.
  if (input.x === undefined && input.y === undefined) return undefined;
  return { x: number(input, 'x', position), y: number(input, 'y', position) };
}

function toolId(board: CanvasSnapshot, newId: () => string, pending = new Set<string>()): string {
  const id = reserveCanvasId(board, callScreenPort('designCommands.ids', 'screen or hotspot ID allocation', newId));
  // Hotspots share the tool allocation space, including IDs allocated in this plan.
  if (pending.has(id) || board.hotspots.some(link => link.id === id)) {
    rejectInput('canvas.screen.id', 'Allocated ID ' + diagnosticLabel(id) + ' is already reserved.');
  }
  pending.add(id);
  return id;
}

export function createScreen({ board, input, html, newId }: PlanInput) {
  screenRoom(board, 'create');
  const frame = frameFields(input);
  const viewportWidth = input.viewportWidth === undefined ? frame.viewportWidth
    : number(input, 'viewportWidth', { min: 240, max: 4096, integer: true });
  const placement = explicitPosition(input) ?? { x: 0, y: 0 };
  const css = input.css === undefined ? {} : { css: string(input, 'css') };
  const fields = { ...frame, ...placement, ...css, viewportWidth, title: string(input, 'title'), html: string(input, 'html') };
  const screen = { ...fields, id: toolId(board, newId), revision: 0 };
  callScreenPort('html', 'screen handle validation', () => elementsFor({ screen, html }));
  return appendScreen(board, screen);
}

function brokenReference(screenId: string, handle: string): never {
  return rejectInput('canvas.screen.link', 'Repair ' + diagnosticLabel(handle) + ' on ' + diagnosticLabel(screenId) + ' before copying.');
}

function sourceReferences(board: CanvasSnapshot, screen: CanvasScreen, html: CanvasHtmlPort) {
  const elements = callScreenPort('html', 'screen handle validation', () => elementsFor({ screen, html }));
  const handles = new Map(elements.map(element => [element.handle, element]));
  const definitions = new Set(board.components.map(component => component.id));
  const instances = board.instances.filter(row => row.screenId === screen.id);
  const hotspots = board.hotspots.filter(row => row.screenId === screen.id);
  for (const row of instances) {
    const element = handles.get(row.handle);
    // Both sides must still exist before copying the binding.
    if (!element || !definitions.has(row.componentId)) brokenReference(screen.id, row.handle);
    // A legacy nested binding can be detached on the source before making a copy.
    assertComponentEdit({ board, screen, elements, element, includeDescendants: false });
  }
  for (const link of hotspots) {
    // A broken source stays visible as a repairable error even if links are omitted.
    if (!handles.has(link.handle) || !validTarget(board, link)) brokenReference(screen.id, link.handle);
  }
  return { instances, hotspots };
}

function validTarget(board: CanvasSnapshot, link: CanvasHotspot): boolean {
  return link.action === 'back' ? link.targetId === undefined : board.screens.some(row => row.id === link.targetId);
}

function copyTitle(input: Input, screen: CanvasScreen): string {
  if (input.title !== undefined) return string(input, 'title');
  // Preserve the copy suffix for old titles already at the input limit.
  const stem = (screen.title ?? 'Screen').slice(0, 15_995).replace(/[\uD800-\uDBFF]$/u, '');
  return stem + ' copy';
}

export function duplicateScreen({ board, input, html, newId }: PlanInput) {
  screenRoom(board, 'duplicate');
  const source = selectScreen(board, input, 'screenRevision');
  const placement = explicitPosition(input) ?? positionBesideScreen(board, source);
  return planCopy({
    board, source, placement, title: copyTitle(input, source), links: copyLinks(input),
    references: sourceReferences(board, source, html), newId,
  });
}

function copyLinks(input: Input): 'none' | 'copy' | 'self' {
  return input.links === undefined ? 'none' : choice(input, 'links', ['none', 'copy', 'self']);
}

export function exploreScreen({ board, input, html, newId }: PlanInput) {
  const count = number(input, 'count', { min: 1, max: 6, integer: true });
  // Check total capacity before scanning the source or requesting any IDs.
  if (board.screens.length + count > 50) {
    rejectInput('canvas.screen.capacity', count + ' copies would exceed 50 active screens.');
  }
  const source = selectScreen(board, input, 'screenRevision');
  const title = copyTitle(input, source);
  const links = copyLinks(input);
  const references = sourceReferences(board, source, html);
  const screenIds: string[] = [];
  let next = board;
  for (let i = 0; i < count; i++) {
    // Earlier copies reserve both space and IDs in the working snapshot.
    const placement = positionBesideScreen(next, source);
    const plan = planCopy({ board: next, source, placement, title, links, references, newId });
    next = plan.board;
    screenIds.push(plan.value.id);
  }
  return { board: next, value: { screenIds } };
}

function planCopy({ board, source, placement, title, links, references, newId }: {
  board: CanvasSnapshot; source: CanvasScreen; placement: CanvasPosition; title: string;
  links: ReturnType<typeof copyLinks>; references: ReturnType<typeof sourceReferences>; newId: () => string;
}) {
  const pending = new Set<string>();
  const id = toolId(board, newId, pending);
  const metadata = {
    ...(source.grids && { grids: source.grids.map(grid => ({ ...grid })) }),
    ...(source.guides && { guides: source.guides.map(guide => ({ ...guide })) }),
  };
  const plan = appendScreen(board, { ...source, ...placement, ...metadata, id, title, revision: 0 });
  // Instance overrides belong to each copy even though definitions remain shared.
  const instances = references.instances.map(row => ({ ...copyCanvasValue(row), screenId: id }));
  const hotspots = links === 'none' ? [] : references.hotspots.map(link => copyHotspot({ board, link, id, links, newId, pending }));
  return { ...plan, board: { ...plan.board, instances: [...board.instances, ...instances], hotspots: [...board.hotspots, ...hotspots] } };
}

export function removeScreen({ board, input, now }: { board: CanvasSnapshot; input: Input; now: () => number }) {
  const plan = planRemoveScreen({ board, input: { screenId: input.screenId, screenRevision: input.screenRevision } }, 'screenRevision');
  return plan(now());
}

function copyHotspot({ board, link, id, links, newId, pending }: {
  board: CanvasSnapshot; link: CanvasHotspot; id: string; links: 'copy' | 'self'; newId: () => string; pending: Set<string>;
}): CanvasHotspot {
  // Ordinary copy keeps each target on the original flow.
  const selfTarget = links === 'self' && link.targetId === link.screenId;
  return { ...copyCanvasValue(link), id: toolId(board, newId, pending), screenId: id, ...(selfTarget && { targetId: id }) };
}
