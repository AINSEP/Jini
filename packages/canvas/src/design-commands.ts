import type { IdGenerator } from '@jini-ai/core/primitives';
import type { CanvasBoardItem, CanvasScreen, CanvasSnapshot } from './contracts.js';
import type { CanvasSignal, CanvasTurn, DesignCanvasDependencies } from './ports.js';
import { arrangeBoard, boardIdReserved } from './commands/board.js';
import { assertRevision, readBoard } from './commands/export.js';
import { choice, fieldError, id, invalid, number, only, record, revision, string, type Input } from './commands/input.js';
import { screenById } from './commands/screen.js';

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

const position = { min: -100_000, max: 100_000 };
const screenKeys = ['title', 'frame', 'html', 'x', 'y'];
const sizes = { phone: [390, 844], tablet: [768, 1024], desktop: [1440, 900] } as const;

function frameFields(input: Input): Pick<CanvasScreen, 'frame' | 'width' | 'height' | 'viewportWidth'> {
  const frame = choice(input, 'frame', ['phone', 'tablet', 'desktop']);
  const [width, height] = sizes[frame];
  return { frame, width, height, viewportWidth: width };
}

const readFields: Record<string, (input: Input) => Partial<CanvasScreen>> = {
  title: input => ({ title: string(input, 'title') }),
  frame: frameFields,
  html: input => ({ html: string(input, 'html') }),
  x: input => ({ x: number(input, 'x', position) }),
  y: input => ({ y: number(input, 'y', position) }),
};

function patchFields(input: Input): Partial<CanvasScreen> {
  only(input, screenKeys);
  return Object.assign({}, ...Object.keys(input).map(key => readFields[key]!(input)));
}

function asScreen(screen: CanvasScreen): Screen {
  return { ...screen, revision: screen.revision ?? 0 };
}

function selectScreen(board: CanvasSnapshot, input: Input): Screen {
  const selected = asScreen(screenById({ board, screenId: id(input, 'screenId') }));
  // The board CAS covers interleaving writes; screen revisions also fence earlier reads.
  if (revision({ expectedRevision: input.revision }) !== selected.revision) invalid('The design screen changed. Read it again before editing.');
  return selected;
}

function nextId(board: CanvasSnapshot, ids: IdGenerator): string {
  const key = id({ key: ids.newId() }, 'key');
  // A collision cannot silently replace another item, including a screen in Trash.
  if (boardIdReserved(board, key)) invalid('The host allocated an existing canvas ID.');
  return key;
}

type Change = { board: CanvasSnapshot; value: CommandValue };
type MutationContext = {
  board: CanvasSnapshot; input: Input; ids: IdGenerator; now: () => number; policy: CanvasDesignCommandPolicy;
};

function appendScreen(board: CanvasSnapshot, screen: Screen): Change {
  return { board: { ...board, screens: [...board.screens, screen] }, value: screen };
}

function screenRoom(board: CanvasSnapshot): void {
  if (board.screens.length >= 50) invalid('This board already has 50 active screens.');
}

function addScreen({ board, input, ids, policy }: MutationContext): Change {
  screenRoom(board);
  only(input, ['command', ...screenKeys]);
  const value = {
    title: string(input, 'title'), html: string(input, 'html'), ...frameFields(input),
    x: input.x === undefined ? 0 : number(input, 'x', position),
    y: input.y === undefined ? 0 : number(input, 'y', position),
  };
  return appendScreen(board, { ...value, id: nextId(board, ids), revision: policy.startingRevision ?? 0 });
}

function updateScreen({ board, input, policy }: MutationContext): Change {
  only(input, ['command', 'screenId', 'revision', 'patch']);
  const screen = selectScreen(board, input);
  const patch = patchFields(record(input.patch));
  const unchanged = Object.entries(patch).every(([key, value]) => record(screen)[key] === value);
  // Empty or identical patches leave both revision counters unchanged.
  // Hosts can opt into treating every patch as a revision event.
  if (unchanged && !policy.bumpRevisionOnNoOpPatch) return { board, value: screen };
  const updated = { ...screen, ...patch, revision: screen.revision + 1 };
  return { board: { ...board, screens: board.screens.map(row => row.id === screen.id ? updated : row) }, value: updated };
}

function duplicateX(screen: Screen, { duplicateOffsetPx = screen.width + 32 }: CanvasDesignCommandPolicy): number {
  const offset = typeof duplicateOffsetPx === 'function' ? duplicateOffsetPx(screen) : duplicateOffsetPx;
  // Host callbacks also have to return a persistable coordinate.
  if (!Number.isFinite(offset)) invalid('The duplicate offset must be finite.');
  const right = screen.x + offset;
  // Prefer the right side, then the left, while preserving position bounds for signed gaps.
  const target = right <= position.max ? right : screen.x - offset;
  return Math.min(position.max, Math.max(position.min, target));
}

function duplicateScreen({ board, input, ids, policy }: MutationContext): Change {
  screenRoom(board);
  only(input, ['command', 'screenId', 'revision']);
  const screen = selectScreen(board, input);
  const sourceTitle = screen.title ?? 'Screen';
  return appendScreen(board, {
    ...screen, id: nextId(board, ids), revision: policy.startingRevision ?? 0,
    title: policy.duplicateTitle?.(sourceTitle) ?? `${sourceTitle} copy`,
    x: duplicateX(screen, policy),
  });
}

function removeScreen({ board, input, now }: MutationContext): Change {
  only(input, ['command', 'screenId', 'revision']);
  const value = { ...selectScreen(board, input) };
  value.revision++;
  const keep = (id: string | undefined) => id !== value.id;
  const trash = { id: value.id, screen: value, deletedAt: now() };
  const { startScreenId, ...rest } = board;
  return {
    board: { ...rest, screens: board.screens.filter(row => keep(row.id)),
      hotspots: board.hotspots.filter(row => keep(row.screenId) && keep(row.targetId)),
      instances: board.instances.filter(row => keep(row.screenId)),
      ...(startScreenId && keep(startScreenId) ? { startScreenId } : {}),
      screenTrash: [...(board.screenTrash ?? []), trash] },
    value,
  };
}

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
  const value: SketchMark = { id: nextId(board, ids), kind, x, y, width: 160, height: 96, ...(text === undefined ? {} : { text }) };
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

const mutations = {
  'screen.add': addScreen, 'screen.update': updateScreen, 'screen.duplicate': duplicateScreen,
  'screen.remove': removeScreen, 'sketch.add': addSketch, 'board.arrange': arrange,
};

export function bindCanvasDesignCommands(dependencies: DesignCanvasDependencies, ports: CanvasDesignCommandPorts): CanvasDesignCommands {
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
      const change = mutations[command]({ board, input: record(input.mutation), ids: ports.ids, now: dependencies.now ?? Date.now, policy });
      if (change.board === board) return { boardRevision: board.revision, value: change.value };
      const next = { ...change.board, revision: board.revision + 1 };
      // The store accepts this revision atomically or rejects it. Never replay a command on a miss.
      const committed = await dependencies.store.commit({ ...turn, expectedRevision, next }, options);
      if (!committed) invalid('The design revision or turn changed. Read the board again before making a new edit.');
      return { boardRevision: next.revision, value: change.value };
    },
  };
}
