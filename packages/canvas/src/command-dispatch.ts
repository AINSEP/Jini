import type { ToolExecutionContext } from '@jini-ai/core';
import type { CanvasCheckpoint, CanvasSnapshot } from './contracts.js';
import type { CanvasTurn, DesignCanvasDependencies } from './ports.js';
import { arrangeBoard, saveBoardLayout } from './commands/board.js';
import { diffCheckpoint } from './commands/checkpoint.js';
import { assertRevision, exportArtifact } from './commands/export.js';
import { inspectScreen } from './commands/inspect.js';
import { setGrid, setGuides } from './commands/guides.js';
import { id, invalid, revision, type Input } from './commands/input.js';
import { applyConstraints, applyLayout, readLayout } from './commands/layout.js';
import { lintBoard } from './commands/lint.js';
import { captureMarkup } from './commands/markup.js';
import {
  applyComponentBind, applyComponentDetach, applyComponentSetProps, applyComponentUpdate, applyToken,
  createComponent, link, patchScreenElement, setStart, setViewport, unlink, type Mutation,
} from './commands/mutations.js';
import { elementsFor, screenById } from './commands/screen.js';
import { createScreen, duplicateScreen, exploreScreen, removeScreen, type ScreenEdit } from './commands/screen-create.js';
import { booleanVector, createVector } from './commands/vector.js';
import type { DesignCommandId } from './schemas.js';
import { revisionLegacyScreens } from './screen-revisions.js';

export interface Invocation {
  dependencies: DesignCanvasDependencies;
  board: CanvasSnapshot;
  input: Input;
  turn: CanvasTurn;
  context: ToolExecutionContext;
  revisionedScreens?: boolean;
}

export type Command = (invocation: Invocation) => unknown | Promise<unknown>;

async function checkpoint({ dependencies, board, input }: Invocation): Promise<CanvasCheckpoint> {
  const checkpointId = id(input, 'checkpointId');
  const history = await dependencies.store.checkpoints({ boardId: board.id });
  const entry = history.find(row => row.id === checkpointId);
  if (!entry) invalid('The checkpoint is not on the selected board.');
  return entry;
}

async function list({ dependencies, board }: Invocation): Promise<readonly {
  id: string; status: CanvasCheckpoint['status']; beforeRevision: number; afterRevision: number;
}[]> {
  const history = await dependencies.store.checkpoints({ boardId: board.id });
  return history.map(row => ({ id: row.id, status: row.status, beforeRevision: row.before.revision, afterRevision: row.after.revision }));
}

async function commit({ invocation, changed, restoreExecutionId }: {
  invocation: Invocation; changed: CanvasSnapshot; restoreExecutionId?: string;
}): Promise<{ revision: number }> {
  const { board, input, turn, context, dependencies } = invocation;
  const expectedRevision = revision(input);
  assertRevision({ board, expected: expectedRevision });
  context.signal.throwIfAborted();
  if (changed === board) return { revision: expectedRevision };
  // Hosts enabling revisioned commands must also fence screen changes made by legacy tools.
  const canonical = invocation.revisionedScreens ? revisionLegacyScreens(board, changed, dependencies.now ?? Date.now) : changed;
  const next = { ...canonical, revision: expectedRevision + 1 };
  const restore = restoreExecutionId === undefined ? {} : { restoreExecutionId };
  const ok = await dependencies.store.commit({ ...turn, ...restore, expectedRevision, next }, { signal: context.signal });
  if (!ok) invalid('The design revision or turn changed. Read the board again before making a new edit.');
  return { revision: next.revision };
}

function mutation(apply: (mutation: Mutation) => CanvasSnapshot): Command {
  return invocation => {
    const { board, input, dependencies } = invocation;
    assertRevision({ board, expected: revision(input) });
    const changed = apply({ board, input, html: dependencies.html });
    return commit({ invocation, changed });
  };
}

async function screenEdit(invocation: Invocation, apply: (mutation: Mutation) => ScreenEdit): Promise<Readonly<Record<string, unknown>>> {
  const { board, input, dependencies } = invocation;
  assertRevision({ board, expected: revision(input) });
  const edit = apply({ board, input, html: dependencies.html });
  const committed = await commit({ invocation, changed: edit.board });
  return { ...committed, ...edit.output };
}

async function restore(invocation: Invocation): Promise<{ revision: number }> {
  const selected = await checkpoint(invocation);
  return commit({ invocation, changed: selected.before, restoreExecutionId: invocation.context.executionId });
}

export const commands: Record<DesignCommandId, Command> = {
  'design.checkpoint.list': list,
  'design.checkpoint.diff': async invocation => diffCheckpoint(await checkpoint(invocation)),
  'design.checkpoint.restore': restore,
  'design.flow.link': mutation(link),
  'design.flow.unlink': mutation(unlink),
  'design.flow.setStart': mutation(setStart),
  'design.flow.read': ({ board }) => ({ revision: board.revision, startScreenId: board.startScreenId, hotspots: board.hotspots }),
  'design.screen.elements': ({ dependencies, board, input }) => {
    const screen = screenById({ board, screenId: id(input, 'screenId') });
    return { revision: board.revision, elements: elementsFor({ screen, html: dependencies.html }).map(element => ({ handle: element.handle, textEditable: element.text !== undefined })) };
  },
  'design.screen.inspect': ({ dependencies, board, input, context }) =>
    inspectScreen({ dependencies, board, input, signal: context.signal }),
  'design.screen.lint': ({ dependencies, board, input, context }) => lintBoard({ dependencies, board, input, signal: context.signal }),
  'design.screen.patchElement': mutation(patchScreenElement),
  'design.screen.setViewport': mutation(setViewport),
  'design.screen.setLayout': mutation(applyLayout),
  'design.screen.setConstraints': mutation(applyConstraints),
  'design.screen.layout': ({ dependencies, board, input, context }) =>
    readLayout({ dependencies, board, input, signal: context.signal }),
  'design.screen.create': invocation => screenEdit(invocation, createScreen),
  'design.screen.duplicate': invocation => screenEdit(invocation, duplicateScreen),
  'design.screen.remove': invocation => screenEdit(invocation, removeScreen),
  'design.screen.explore': invocation => screenEdit(invocation, exploreScreen),
  'design.screen.setGrid': mutation(setGrid),
  'design.screen.setGuides': mutation(setGuides),
  'design.component.create': mutation(createComponent),
  'design.component.update': mutation(applyComponentUpdate),
  'design.component.bind': mutation(applyComponentBind),
  'design.component.detach': mutation(applyComponentDetach),
  'design.component.setProps': mutation(applyComponentSetProps),
  'design.component.list': ({ board }) => ({ revision: board.revision, components: board.components, instances: board.instances }),
  'design.token.list': ({ board }) => ({ revision: board.revision, tokens: board.tokens }),
  'design.token.set': mutation(applyToken),
  'design.board.arrange': mutation(arrangeBoard),
  'design.board.saveLayout': mutation(saveBoardLayout),
  'design.vector.create': mutation(createVector),
  'design.vector.boolean': async invocation => {
    const { board, input, dependencies, context } = invocation;
    assertRevision({ board, expected: revision(input) });
    const changed = await booleanVector({ board, input, pathOps: dependencies.pathOps, signal: context.signal });
    return commit({ invocation, changed });
  },
  'design.export.png': invocation => exportArtifact({ ...invocation, signal: invocation.context.signal, format: 'png', fullPage: false }),
  'design.export.pdf': invocation => exportArtifact({ ...invocation, signal: invocation.context.signal, format: 'pdf', fullPage: false }),
  'design.export.svg': invocation => exportArtifact({ ...invocation, signal: invocation.context.signal, format: 'svg', fullPage: false }),
  'design.markup.capture': invocation => captureMarkup({ ...invocation, signal: invocation.context.signal }),
};
