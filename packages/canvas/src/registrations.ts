import { bindCanvasDesignCommands, type CanvasDesignCommandPorts, type CanvasDesignCommands } from './design-commands.js';
import type { ToolExecutionContext, ToolPolicy, ToolRegistration, ToolRegistry } from '@jini-ai/core';
import type { CanvasTurnStatus } from './contracts.js';
import { commands } from './command-dispatch.js';
import { readBoard } from './commands/export.js';
import { id, invalid, only, record, revision, type Input } from './commands/input.js';
import type { CanvasTurn, DesignCanvasDependencies } from './ports.js';
import { designCommandSchemas, type DesignCommandId } from './schemas.js';

const descriptions: Record<DesignCommandId, string> = {
  'design.checkpoint.list': 'List durable design turn checkpoints and their before and after revision numbers.',
  'design.checkpoint.diff': 'Summarize added, removed and updated stable IDs in one design checkpoint.',
  'design.checkpoint.restore': 'Restore the before state as a new revision. Requires human approval of this board, checkpoint and revision.',
  'design.flow.link': 'Create or replace a stable hotspot on a handled element, with navigate, overlay or back behavior.',
  'design.flow.unlink': 'Remove a prototype hotspot by its stable ID.',
  'design.flow.setStart': 'Choose an existing screen as the prototype flow start.',
  'design.flow.read': 'Read the revision, start screen and data-only prototype hotspots.',
  'design.screen.elements': 'List stable data-agent-element handles and whether each supports leaf text edits.',
  'design.screen.patchElement': 'Edit escaped leaf text or allowlisted layout and spacing styles by stable handle.',
  'design.screen.setViewport': 'Set a screen viewport width in CSS pixels without changing board geometry.',
  'design.component.create': 'Create a board-local linked text or HTML definition with typed properties, optionally attaching it to a screen element.',
  'design.component.update': 'Update a board-local definition and re-materialize its instances, keeping their property values.',
  'design.component.bind': 'Attach an existing board-local component to an element with optional text override and property values.',
  'design.component.detach': 'Materialize an existing linked instance and unlink it from its definition.',
  'design.component.setProps': 'Set the property values of one instance and materialize them into its element.',
  'design.component.list': 'List board-local component definitions, instances and explicit overrides.',
  'design.token.list': 'List board-local typed CSS variable tokens.',
  'design.token.set': 'Set a named board-local CSS variable with a color, length or number value.',
  'design.board.arrange': 'Arrange board screens, reference images and marks by ID, through the same revision fence as dragging.',
  'design.board.saveLayout': 'Save human board-item layout and free drawing JSON together. Requires the host to authorize direct editing.',
  'design.export.png': 'Render a pinned screen or host-composed board to an opaque PNG artifact reference.',
  'design.export.pdf': 'Render a pinned screen or host-composed board to an opaque PDF artifact reference.',
  'design.markup.capture': 'Render a pinned screen to a full-page PNG reference with CSS-pixel geometry, scale and truncation.',
  'design.screen.inspect': 'Inspect one handled element: inline declarations, token references, probable tokens, handled ancestors and its linked component instance.',
  'design.screen.setLayout': 'Set stack or grid auto layout, direction, gap, padding, alignment, wrap and child hug, fill or fixed sizing by stable handle.',
  'design.screen.setConstraints': 'Pin a child with absolute positioning and Figma-style left, right, top, bottom, center, stretch or scale constraints.',
  'design.screen.layout': 'Read the derived layout mode, sizing and constraints for handled elements, with measured boxes when a layout port is bound.',
  'design.screen.create': 'Create a screen from HTML and CSS at a board position, with a title and viewport width.',
  'design.screen.duplicate': 'Deep copy a screen with a new ID, keeping element handles and optionally re-targeting its hotspots.',
  'design.screen.remove': 'Remove a screen with its hotspots and instances, reassigning or clearing the start screen. Requires human approval of this board, screen and revision.',
  'design.screen.explore': 'Duplicate a screen into one to six side-by-side design directions and return the new screen IDs.',
  'design.screen.setGrid': "Replace a screen's layout grids: column, row or combined tracks with gutters, margins and optional colors.",
  'design.screen.setGuides': "Replace a screen's ruler guides with stable IDs, axes and screen-pixel positions.",
  'design.export.svg': 'Render a pinned screen or host-composed board to a vector SVG artifact reference.',
  'design.vector.create': 'Create a vector board item from SVG path data with an optional fill and stroke.',
  'design.vector.boolean': 'Combine vector items with union, subtract, intersect or exclude, replacing the operands with the result.',
  'design.screen.lint': 'Lint screens for token drift, missing alt text, unnamed controls, unstable or duplicate handles, dangling hotspots, contrast and accessibility violations.',
};

const readOnly: ReadonlySet<DesignCommandId> = new Set([
  'design.checkpoint.list', 'design.checkpoint.diff', 'design.flow.read',
  'design.screen.elements', 'design.component.list', 'design.token.list',
  'design.screen.inspect', 'design.screen.layout',
  'design.screen.lint',
]);

function commandInput({ toolId, raw }: { toolId: DesignCommandId; raw: unknown }): Input {
  const input = record(raw);
  only(input, Object.keys(designCommandSchemas[toolId].properties));
  id(input, 'boardId');
  return input;
}

interface ApprovalMessages {
  readonly mismatch: string;
  readonly expired: string;
}

interface ApprovalBinding {
  readonly fields: readonly string[];
  readonly messages: ApprovalMessages;
}

const approvals: Partial<Record<DesignCommandId, ApprovalBinding>> = {
  'design.checkpoint.restore': {
    fields: ['checkpointId'],
    messages: {
      mismatch: 'The restore target does not match this approval principal.',
      expired: 'The restore approval expired. Read the current revision and request approval again.',
    },
  },
  'design.screen.remove': {
    fields: ['screenId'],
    messages: {
      mismatch: 'The screen removal target does not match this approval principal. Details: canvas.screen.remove.approval-mismatch',
      expired: 'The screen removal approval expired. Read the current revision and request approval again. Details: canvas.screen.remove.approval-expired',
    },
  },
};

function bindApproval({ toolId, binding, policy, now, approvalMs }: {
  toolId: DesignCommandId; binding: ApprovalBinding; policy: ToolPolicy; now: () => number; approvalMs: number;
}): { policy: ToolPolicy; verify: (context: ToolExecutionContext) => void } {
  const bindings = new WeakMap<object, { principalId: string; expiresAt: number }>();
  return {
    policy: {
      authorize: request => {
        const input = commandInput({ toolId, raw: request.input });
        binding.fields.forEach(field => id(input, field));
        revision(input);
        // Executor gives the authorization, confirmation and handler the same normalized object.
        // Freeze its primitive target fields before approval so a pending dialog cannot retarget it.
        bindings.set(Object.freeze(input), { principalId: request.principal.id, expiresAt: now() + approvalMs });
        return policy.authorize(request);
      },
    },
    verify: context => {
      const input = record(context.input);
      const approved = bindings.get(input);
      bindings.delete(input);
      if (!approved || approved.principalId !== context.principal.id) invalid(binding.messages.mismatch);
      if (now() >= approved.expiresAt) invalid(binding.messages.expired);
    },
  };
}

function registration({ toolId, dependencies, approvalMs, revisionedScreens }: {
  toolId: DesignCommandId; dependencies: DesignCanvasDependencies; approvalMs: number; revisionedScreens: boolean;
}): ToolRegistration {
  const confirmed = approvals[toolId];
  const approval = confirmed
    ? bindApproval({ toolId, binding: confirmed, policy: dependencies.policy, now: dependencies.now ?? Date.now, approvalMs })
    : undefined;
  const isRead = readOnly.has(toolId);
  return {
    descriptor: {
      id: toolId, description: descriptions[toolId], inputSchema: designCommandSchemas[toolId],
      readOnly: isRead, sideEffects: isRead ? 'none' : 'mutates-durable-state',
      ...(approval ? { requiresConfirmation: true } : {}),
    },
    policy: approval?.policy ?? dependencies.policy,
    handler: async context => {
      approval?.verify(context);
      context.signal.throwIfAborted();
      const input = commandInput({ toolId, raw: context.input });
      const boardId = id(input, 'boardId');
      const turn = { boardId, principal: context.principal, run: context.run };
      const board = await readBoard({ dependencies, boardId });
      return commands[toolId]({ dependencies, board, input, turn, context, revisionedScreens });
    },
  };
}

export interface DesignCanvas {
  readonly commands?: CanvasDesignCommands;
  readonly registrations: readonly ToolRegistration[];
  register(required: { readonly registry: ToolRegistry }): void;
  /** Host lifecycle callback, including after a failed or cancelled turn. */
  finishTurn(required: CanvasTurn & { readonly status: CanvasTurnStatus }): Promise<void>;
}

interface DesignCanvasOptions {
  readonly restoreApprovalMs?: number;
  readonly designCommands?: CanvasDesignCommandPorts;
}

export function createDesignCanvas(dependencies: DesignCanvasDependencies, options: DesignCanvasOptions & { designCommands: CanvasDesignCommandPorts }): DesignCanvas & { commands: CanvasDesignCommands };
export function createDesignCanvas(dependencies: DesignCanvasDependencies, options?: DesignCanvasOptions): DesignCanvas;
export function createDesignCanvas(dependencies: DesignCanvasDependencies, { restoreApprovalMs = 120_000, designCommands }: DesignCanvasOptions = {}): DesignCanvas {
  if (typeof dependencies.policy?.authorize !== 'function') invalid('A host authorization policy is required for design commands.');
  if (!Number.isSafeInteger(restoreApprovalMs) || restoreApprovalMs < 1) invalid('The restore approval window must be a positive duration.');
  const keys = Object.keys(designCommandSchemas) as DesignCommandId[];
  const registrations = keys.filter(toolId => available({ toolId, dependencies })).map(toolId => registration({ toolId, dependencies, approvalMs: restoreApprovalMs, revisionedScreens: Boolean(designCommands) }));
  return {
    registrations,
    ...(designCommands ? { commands: bindCanvasDesignCommands(dependencies, designCommands) } : {}),
    register: ({ registry }) => { registrations.forEach(entry => registry.register(entry)); },
    finishTurn: turn => dependencies.store.finishTurn(turn),
  };
}

function available({ toolId, dependencies }: { toolId: DesignCommandId; dependencies: DesignCanvasDependencies }): boolean {
  if (toolId.startsWith('design.export.') || toolId === 'design.markup.capture') return Boolean(dependencies.render && dependencies.output);
  return true;
}
