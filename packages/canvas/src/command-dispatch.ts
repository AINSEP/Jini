import type { IdGenerator } from '@jini-ai/core/primitives';
import type { ToolExecutionContext } from '@jini-ai/core';
import type { CanvasCheckpoint, CanvasSnapshot } from './contracts.js';
import type { CanvasTurn, DesignCanvasDependencies } from './ports.js';
import { arrangeBoard, saveBoardLayout } from './commands/board.js';
import { addComponentVariant, removeComponentVariant, setComponentVariant } from './commands/component.js';
import { setConstraints } from './commands/constraints.js';
import { diffCheckpoint } from './commands/checkpoint.js';
import { assertRevision, exportArtifact, exportSvg } from './commands/export.js';
import { id, invalid, rejectInput, revision, type Input } from './commands/input.js';
import { setGrid, setGuides } from './commands/guides.js';
import { inspectScreen } from './commands/inspect.js';
import { readLayout, setLayout } from './commands/layout.js';
import { lintScreen } from './commands/lint.js';
import { captureMarkup } from './commands/markup.js';
import {
  applyComponentBind, applyComponentDetach, applyComponentResetProps, applyComponentSetProps, applyComponentUpdate, applyToken,
  createComponent, link, patchScreenElement, setStart, setViewport, unlink, type Mutation,
} from './commands/mutations.js';
import { moveScreenElement } from './commands/move-element.js';
import { elementsFor, screenById } from './commands/screen.js';
import { createScreen, duplicateScreen, exploreScreen, removeScreen } from './commands/screen-tools.js';
import type { DesignCommandId } from './schemas.js';
import { revisionLegacyScreens } from './screen-revisions.js';

export interface Invocation {
  dependencies: DesignCanvasDependencies;
  board: CanvasSnapshot;
  input: Input;
  turn: CanvasTurn;
  context: ToolExecutionContext;
  screenIds?: IdGenerator;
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
  const canonical = invocation.screenIds ? revisionLegacyScreens(board, changed, dependencies.now ?? Date.now) : changed;
  const next = { ...canonical, revision: expectedRevision + 1 };
  const restore = restoreExecutionId === undefined ? {} : { restoreExecutionId };
  const ok = await dependencies.store.commit({ ...turn, ...restore, expectedRevision, next }, { signal: context.signal });
  if (!ok) {
    // A cancelled store attempt may also decline the write. Preserve the signal's reason.
    context.signal.throwIfAborted();
    const operation = restoreExecutionId === undefined ? 'the design edit' : 'the checkpoint restore';
    rejectInput('canvas.commit.conflict', `The design revision or turn changed. Read the board again before making a new edit. The board revision or turn changed before ${operation} could be saved.`);
  }
  return { revision: next.revision };
}

function mutation(apply: (mutation: Mutation) => CanvasSnapshot): Command {
  return invocation => {
    const { board, input, dependencies } = invocation;
    invocation.context.signal.throwIfAborted();
    assertRevision({ board, expected: revision(input) });
    const changed = apply({ board, input, html: dependencies.html });
    return commit({ invocation, changed });
  };
}

function screenTool<T, R extends object>(
  plan: (input: Parameters<typeof createScreen>[0]) => { board: CanvasSnapshot; value: T },
  output: (value: T) => R,
): Command {
  return async invocation => {
    const { board, input, dependencies, context, screenIds } = invocation;
    context.signal.throwIfAborted();
    assertRevision({ board, expected: revision(input) });
    // Only hosts binding revisioned design commands can allocate tool IDs.
    if (!screenIds) rejectInput('canvas.port.missing', 'Bind designCommands.ids to use screen lifecycle tools.');
    const changed = plan({ board, input, html: dependencies.html, newId: () => screenIds.newId() });
    const result = await commit({ invocation, changed: changed.board });
    return { ...result, ...output(changed.value) };
  };
}

function screenIdentity({ id: screenId, revision: screenRevision }: ReturnType<typeof createScreen>['value']) {
  return { screenId, screenRevision };
}

async function remove(invocation: Invocation): Promise<{ revision: number; screenId: string }> {
  const { board, input, context, dependencies } = invocation;
  context.signal.throwIfAborted();
  assertRevision({ board, expected: revision(input) });
  const changed = removeScreen({ board, input, now: dependencies.now ?? Date.now });
  const result = await commit({ invocation, changed: changed.board });
  return { ...result, screenId: changed.value.id };
}

async function restore(invocation: Invocation): Promise<{ revision: number }> {
  invocation.context.signal.throwIfAborted();
  assertRevision({ board: invocation.board, expected: revision(invocation.input) });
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
  'design.screen.create': screenTool(createScreen, screenIdentity),
  'design.screen.duplicate': screenTool(duplicateScreen, screenIdentity),
  'design.screen.explore': screenTool(exploreScreen, value => value),
  'design.screen.remove': remove,
  'design.screen.elements': ({ dependencies, board, input }) => {
    const screen = screenById({ board, screenId: id(input, 'screenId') });
    return { revision: board.revision, screenRevision: screen.revision ?? 0, elements: elementsFor({ screen, html: dependencies.html }).map(element => ({ handle: element.handle, textEditable: element.text !== undefined })) };
  },
  'design.screen.lint': lintScreen,
  'design.screen.inspect': inspectScreen,
  'design.screen.layout': readLayout,
  'design.screen.setLayout': mutation(setLayout),
  'design.screen.setConstraints': mutation(setConstraints),
  'design.screen.patchElement': mutation(patchScreenElement),
  'design.screen.moveElement': mutation(moveScreenElement),
  'design.screen.setViewport': mutation(setViewport),
  'design.screen.setGrid': mutation(setGrid),
  'design.screen.setGuides': mutation(setGuides),
  'design.component.create': mutation(createComponent),
  'design.component.update': mutation(applyComponentUpdate),
  'design.component.bind': mutation(applyComponentBind),
  'design.component.detach': mutation(applyComponentDetach),
  'design.component.setProps': mutation(applyComponentSetProps),
  'design.component.resetProps': mutation(applyComponentResetProps),
  'design.component.addVariant': mutation(addComponentVariant),
  'design.component.removeVariant': mutation(removeComponentVariant),
  'design.component.setVariant': mutation(setComponentVariant),
  'design.component.list': ({ board }) => ({ revision: board.revision, components: board.components, instances: board.instances }),
  'design.token.list': ({ board }) => ({ revision: board.revision, tokens: board.tokens }),
  'design.token.set': mutation(applyToken),
  'design.board.arrange': mutation(arrangeBoard),
  'design.board.saveLayout': mutation(saveBoardLayout),
  'design.export.png': invocation => exportArtifact({ ...invocation, signal: invocation.context.signal, format: 'png', fullPage: false }),
  'design.export.pdf': invocation => exportArtifact({ ...invocation, signal: invocation.context.signal, format: 'pdf', fullPage: false }),
  'design.export.svg': invocation => exportSvg({ ...invocation, signal: invocation.context.signal }),
  'design.markup.capture': invocation => captureMarkup({ ...invocation, signal: invocation.context.signal }),
};
