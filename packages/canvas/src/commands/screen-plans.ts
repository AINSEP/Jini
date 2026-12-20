import type { CanvasScreen, CanvasSnapshot } from '../contracts.js';
import { choice, diagnosticLabel, id, number, only, record, rejectInput, revision, string, type Input } from './input.js';
import { replaceScreen, screenById } from './screen.js';

export const position = { min: -100_000, max: 100_000 };
const screenKeys = ['title', 'frame', 'html', 'x', 'y'];
const sizes = { phone: [390, 844], tablet: [768, 1024], desktop: [1440, 900] } as const;

export function frameFields(input: Input): Pick<CanvasScreen, 'frame' | 'width' | 'height' | 'viewportWidth'> {
  const frame = choice(input, 'frame', ['phone', 'tablet', 'desktop']);
  const [width, height] = sizes[frame];
  return { frame, width, height, viewportWidth: width };
}

const readFields: Record<string, (input: Input, htmlMaxLength?: number) => Partial<CanvasScreen>> = {
  title: input => ({ title: string(input, 'title') }),
  frame: frameFields,
  html: (input, maxLength) => ({ html: string(input, 'html', maxLength) }),
  x: input => ({ x: number(input, 'x', position) }),
  y: input => ({ y: number(input, 'y', position) }),
};

function patchFields(input: Input, htmlMaxLength?: number): Partial<CanvasScreen> {
  only(input, screenKeys);
  return Object.assign({}, ...Object.keys(input).map(key => readFields[key]!(input, htmlMaxLength)));
}

export function asScreen(screen: CanvasScreen): RevisionedScreen {
  return { ...screen, revision: screen.revision ?? 0 };
}

export function selectScreen(board: CanvasSnapshot, input: Input, key = 'revision'): RevisionedScreen {
  const selected = asScreen(screenById({ board, screenId: id(input, 'screenId') }));
  // The board CAS covers interleaving writes; screen revisions also fence earlier reads.
  const expected = key === 'revision'
    ? revision({ expectedRevision: input.revision })
    : number(input, key, { min: 0, max: Number.MAX_SAFE_INTEGER, integer: true });
  if (expected !== selected.revision) {
    rejectInput('canvas.screen.stale', `The design screen changed. Read it again before editing. Screen ${diagnosticLabel(selected.id)} changed. Reload it before editing.`);
  }
  return selected;
}

export function reserveCanvasId(board: CanvasSnapshot, candidate: string): string {
  const key = id({ key: candidate }, 'key');
  const occupied = [...board.screens, ...board.items, ...board.drawing, ...(board.screenTrash ?? [])];
  // A collision cannot silently replace another item, including a screen in Trash.
  if (occupied.some(row => row.id === key)) {
    rejectInput('canvas.screen.id', `The host allocated an existing canvas ID. Allocated ID ${diagnosticLabel(key)} is already reserved.`);
  }
  return key;
}

type RevisionedScreen = CanvasScreen & { revision: number };
type ScreenPlan = { board: CanvasSnapshot; value: RevisionedScreen };
type ScreenInput = { board: CanvasSnapshot; input: Input; htmlMaxLength?: number | undefined };

export function appendScreen(board: CanvasSnapshot, screen: RevisionedScreen): ScreenPlan {
  return { board: { ...board, screens: [...board.screens, screen] }, value: screen };
}

export function screenRoom(board: CanvasSnapshot, operation?: 'create' | 'duplicate'): void {
  // Only active screens spend this board's screen capacity.
  if (board.screens.length >= 50) {
    const message = {
      create: 'Adding a screen would exceed 50 active screens.',
      duplicate: '1 copies would exceed 50 active screens.',
      host: 'This board already has 50 active screens. Adding a screen would exceed that limit.',
    };
    rejectInput('canvas.screen.capacity', message[operation ?? 'host']);
  }
}

// Validate before the host consumes an ID. Applying the plan uses only the supplied candidate.
export function planAddScreen({ board, input, htmlMaxLength }: ScreenInput): (candidate: string, startingRevision: number) => ScreenPlan {
  screenRoom(board);
  only(input, ['command', ...screenKeys]);
  const value = {
    title: string(input, 'title'), html: string(input, 'html', htmlMaxLength), ...frameFields(input),
    x: input.x === undefined ? 0 : number(input, 'x', position),
    y: input.y === undefined ? 0 : number(input, 'y', position),
  };
  return (candidate, startingRevision) => appendScreen(board, { ...value, id: reserveCanvasId(board, candidate), revision: startingRevision });
}

export function planUpdateScreen({ board, input, htmlMaxLength }: ScreenInput, bumpRevisionOnNoOpPatch = false): ScreenPlan {
  only(input, ['command', 'screenId', 'revision', 'patch']);
  const screen = selectScreen(board, input);
  // Done (row 04): Guard referenced handles and linked content on host HTML patches.
  // The host calls assertHostHtmlPatch on this plan before commit.
  const patch = patchFields(record(input.patch, 'patch'), htmlMaxLength);
  const unchanged = Object.entries(patch).every(([key, value]) => record(screen)[key] === value);
  // Empty or identical patches leave both revision counters unchanged.
  // Hosts can opt into treating every patch as a revision event.
  if (unchanged && !bumpRevisionOnNoOpPatch) return { board, value: screen };
  const updated = { ...screen, ...patch, revision: screen.revision + 1 };
  return { board: replaceScreen({ board, replacement: updated }), value: updated };
}

export function prepareDuplicateScreen({ board, input }: ScreenInput): RevisionedScreen {
  screenRoom(board);
  only(input, ['command', 'screenId', 'revision']);
  return selectScreen(board, input);
}

export function planDuplicateScreen({ board, screen, screenId, title, offset, startingRevision }: {
  board: CanvasSnapshot; screen: RevisionedScreen; screenId: string; title: string; offset: number; startingRevision: number;
}): ScreenPlan {
  // Row 09: Tool copies need scaled, collision-aware placement, handle checks, and link modes.
  // duplicateScreen provides those rules for tool calls.
  // Host callbacks also have to return a persistable coordinate.
  if (!Number.isFinite(offset)) rejectInput('canvas.input.field', 'The duplicate offset must be finite.');
  const right = screen.x + offset;
  // Prefer the right side, then the left, while preserving position bounds for signed gaps.
  const target = right <= position.max ? right : screen.x - offset;
  const x = Math.min(position.max, Math.max(position.min, target));
  return appendScreen(board, { ...screen, id: screenId, revision: startingRevision, title, x });
}

export function planRemoveScreen({ board, input }: ScreenInput, revisionKey = 'revision'): (deletedAt: number) => ScreenPlan {
  only(input, ['command', 'screenId', revisionKey]);
  const screen = selectScreen(board, input, revisionKey);
  const value = { ...screen, revision: screen.revision + 1 };
  const keep = (id: string | undefined) => id !== value.id;
  const { startScreenId, ...rest } = board;
  // Clear a removed start so callers can choose a replacement explicitly.
  return deletedAt => ({
    board: { ...rest, screens: board.screens.filter(row => keep(row.id)),
      hotspots: board.hotspots.filter(row => keep(row.screenId) && keep(row.targetId)),
      instances: board.instances.filter(row => keep(row.screenId)),
      ...(startScreenId && keep(startScreenId) ? { startScreenId } : {}),
      screenTrash: [...(board.screenTrash ?? []), { id: value.id, screen: value, deletedAt }] },
    value,
  });
}
