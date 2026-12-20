import type { IdGenerator } from '@jini-ai/core/primitives';
import type { CanvasBoardItem, CanvasScreen, CanvasSnapshot } from './contracts.js';
import type { CanvasSignal, CanvasTurn, DesignCanvasDependencies } from './ports.js';
import { arrangeBoard } from './commands/board.js';
import { assertRevision, readBoard } from './commands/export.js';
import { choice, fieldError, id, invalid, number, only, record, rejectInput, revision, string, type Input } from './commands/input.js';
import { assertHostHtmlPatch, screenById } from './commands/screen.js';
import { asScreen, planAddScreen, planDuplicateScreen, planRemoveScreen, planUpdateScreen, position, prepareDuplicateScreen, reserveCanvasId } from './commands/screen-plans.js';

export interface ScreenFields {
  title: string;
  frame: 'phone' | 'tablet' | 'desktop';
  html: string;
  x?: number;
  y?: number;
}
export interface BoardRef { appId: string; boardId: string }
export interface ScreenRef { screenId: string; revision: number }
export type Screen = CanvasScreen & { revision: number };
export type SketchMark = CanvasBoardItem & { kind: 'note' | 'arrow' | 'box' };
export type DesignMutation =
  | ({ command: 'screen.add' } & ScreenFields)
  | ({ command: 'screen.update'; patch: Partial<ScreenFields> } & ScreenRef)
  | ({ command: 'screen.duplicate' | 'screen.remove' } & ScreenRef)
  | { command: 'sketch.add'; kind: SketchMark['kind']; x: number; y: number; text?: string }
  | { command: 'board.arrange'; items: readonly { id: string; x: number; y: number; scale?: number }[] };

type CommandValue = Screen | SketchMark | { moved: readonly string[] };
type Options = { signal?: CanvasSignal };
export interface CanvasDesignCommands {
  readScreen(input: BoardRef & { screenId: string }, options?: Options): Promise<Screen>;
  mutate(input: BoardRef & { mutation: DesignMutation; expectedBoardRevision?: number }, options?: Options):
    Promise<{ boardRevision: number; value: CommandValue }>;
}

export interface CanvasDesignCommandPolicy {
  duplicateTitle?: (sourceTitle: string) => string;
  /** Initial revision of both added and duplicated screens. */
  startingRevision?: number;
  /** Horizontal distance from the source, in canvas pixels. A function can account for frame and scale. */
  duplicateOffsetPx?: number | ((source: Readonly<Screen>) => number);
  bumpRevisionOnNoOpPatch?: boolean;
}

export interface CanvasDesignCommandPorts {
  policy?: CanvasDesignCommandPolicy;
  ids: IdGenerator;
  /** Authenticate and authorize the app/board pair, then return its canonical store turn. */
  authorize(input: BoardRef & { operation: 'read' | DesignMutation['command'] }, options: Options): Promise<CanvasTurn>;
}

type Change = { board: CanvasSnapshot; value: CommandValue };
type MutationContext = { html: DesignCanvasDependencies['html']; board: CanvasSnapshot; input: Input; ids: IdGenerator; now: () => number; policy: CanvasDesignCommandPolicy; htmlMaxLength: number | undefined };

function addSketch({ board, input, ids }: MutationContext): Change {
  only(input, ['command', 'kind', 'x', 'y', 'text']);
  // Image assets and independent drawing elements do not spend the sketch budget.
  // Path geometry has its own budget, independent of sketch marks.
  const marks = board.items.filter(row => row.kind === 'note' || row.kind === 'arrow' || row.kind === 'box');
  if (marks.length >= 250) fieldError('items', 'at most 250 sketch marks', 'This board already has 250 marks.');
  const kind = choice(input, 'kind', ['note', 'arrow', 'box']);
  const text = input.text === undefined ? undefined : string(input, 'text');
  if (text !== undefined && Array.from(text).length > 240) invalid('Sketch text is limited to 240 characters.');
  const x = number(input, 'x', position), y = number(input, 'y', position);
  const value: SketchMark = { id: reserveCanvasId(board, ids.newId()), kind, x, y, width: 160, height: 96, ...(text === undefined ? {} : { text }) };
  return { board: { ...board, items: [...board.items, value] }, value };
}

function arrange({ board, input }: MutationContext): Change {
  only(input, ['command', 'items']);
  // The legacy layout command also accepts dimensions. This command only permits placement.
  if (Array.isArray(input.items)) input.items.forEach(item => only(record(item), ['id', 'x', 'y', 'scale']));
  const changed = arrangeBoard({ board, input });
  const moved: string[] = [];
  const screens = changed.screens.map((row, index) => {
    if (row === board.screens[index]) return row;
    moved.push(row.id);
    return { ...row, revision: asScreen(row).revision + 1 };
  });
  changed.items.forEach((row, index) => { if (row !== board.items[index]) moved.push(row.id); });
  return { board: changed === board ? board : { ...changed, screens }, value: { moved } };
}

function duplicate({ board, input, ids, policy }: MutationContext): Change {
  const screen = prepareDuplicateScreen({ board, input });
  const screenId = reserveCanvasId(board, ids.newId());
  const sourceTitle = screen.title ?? 'Screen';
  const title = policy.duplicateTitle?.(sourceTitle) ?? `${sourceTitle} copy`;
  const { duplicateOffsetPx = screen.width + 32 } = policy;
  // Hosts may calculate the offset from the selected frame and its scale.
  const offset = typeof duplicateOffsetPx === 'function' ? duplicateOffsetPx(screen) : duplicateOffsetPx;
  return planDuplicateScreen({ board, screen, screenId, title, offset, startingRevision: policy.startingRevision ?? 0 });
}

const mutations = {
  'screen.add': ({ board, input, ids, policy, htmlMaxLength }: MutationContext) =>
    planAddScreen({ board, input, htmlMaxLength })(ids.newId(), policy.startingRevision ?? 0),
  'screen.update': ({ board, html, input, policy, htmlMaxLength }: MutationContext) => {
    const change = planUpdateScreen({ board, input, htmlMaxLength }, policy.bumpRevisionOnNoOpPatch);
    const before = screenById({ board, screenId: change.value.id });
    assertHostHtmlPatch({ board, before, after: change.value, html });
    return change;
  },
  'screen.duplicate': duplicate,
  'screen.remove': ({ board, input, now }: MutationContext) => planRemoveScreen({ board, input })(now()),
  'sketch.add': addSketch,
  'board.arrange': arrange,
};

export function bindCanvasDesignCommands(dependencies: DesignCanvasDependencies, ports: CanvasDesignCommandPorts, htmlMaxLength = 1_000_000): CanvasDesignCommands {
  const policy = { ...ports.policy };
  revision({ expectedRevision: policy.startingRevision ?? 0 });

  async function load(input: BoardRef, operation: Parameters<typeof ports.authorize>[0]['operation'], options: Options) {
    options.signal?.throwIfAborted();
    const turn = await ports.authorize({ appId: id(record(input), 'appId'), boardId: id(record(input), 'boardId'), operation }, options);
    const board = await readBoard({ dependencies, boardId: turn.boardId });
    options.signal?.throwIfAborted();
    return { turn, board };
  }

  return {
    async readScreen(input, options = {}) {
      const { board } = await load(input, 'read', options);
      return asScreen(screenById({ board, screenId: id(record(input), 'screenId') }));
    },
    async mutate(input, options = {}) {
      const command = choice(record(input.mutation), 'command', Object.keys(mutations) as DesignMutation['command'][]);
      const { board, turn } = await load(input, command, options);
      const expectedRevision = revision({ expectedRevision: input.expectedBoardRevision ?? board.revision });
      assertRevision({ board, expected: expectedRevision });
      const change = mutations[command]({ board, input: record(input.mutation), ids: ports.ids, html: dependencies.html, now: dependencies.now ?? Date.now, policy, htmlMaxLength });
      if (change.board === board) return { boardRevision: board.revision, value: change.value };
      const next = { ...change.board, revision: board.revision + 1 };
      // The store accepts this revision atomically or rejects it. Never replay a command on a miss.
      const committed = await dependencies.store.commit({ ...turn, expectedRevision, next }, options);
      if (!committed) {
        // A store may decline the write after cancellation without throwing.
        options.signal?.throwIfAborted();
        rejectInput('canvas.commit.conflict', 'The design revision or turn changed. Read the board again before making a new edit.');
      }
      return { boardRevision: next.revision, value: change.value };
    },
  };
}
