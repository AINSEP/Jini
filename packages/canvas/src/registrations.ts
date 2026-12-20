import { bindCanvasDesignCommands, type CanvasDesignCommandPorts, type CanvasDesignCommands } from './design-commands.js';
import type { ToolExecutionContext, ToolPolicy, ToolRegistration, ToolRegistry } from '@jini-ai/core';
import type { CanvasTurnStatus } from './contracts.js';
import { commands } from './command-dispatch.js';
import { readBoard } from './commands/export.js';
import { diagnosticLabel, id, invalid, number, only, record, rejectInput, revision, type Input } from './commands/input.js';
import type { CanvasTurn, DesignCanvasDependencies } from './ports.js';
import { designCommandSchemas, type DesignCommandId } from './schemas.js';

const restoreId = 'design.checkpoint.restore';
const removeId = 'design.screen.remove';
const descriptions: Record<DesignCommandId, string> = {
  'design.checkpoint.list': 'List durable design turn checkpoints and their before and after revision numbers.',
  'design.checkpoint.diff': 'Summarize added, removed and updated stable IDs in one design checkpoint.',
  'design.checkpoint.restore': 'Restore the before state as a new revision. Requires human approval of this board, checkpoint and revision.',
  'design.flow.link': 'Create or replace a stable hotspot on a handled element, with navigate, overlay or back behavior. Supports click, hover, or a screen-wide delay, plus optional transition data.',
  'design.flow.unlink': 'Remove a prototype hotspot by its stable ID.',
  'design.flow.setStart': 'Choose an existing screen as the prototype flow start.',
  'design.flow.read': 'Read the revision, start screen and data-only prototype hotspots.',
  'design.screen.create': 'Create a screen at the origin or a supplied x/y pair using a host-allocated ID.',
  'design.screen.explore': 'Create one to six linked variations beside a revisioned source in one board edit. Outgoing hotspots are optional.',
  'design.screen.duplicate': 'Copy a revisioned screen beside the source or at a supplied x/y pair. Components stay linked. Outgoing hotspots are optional.',
  [removeId]: 'Move a screen to Trash and clear its prototype links and component bindings. Requires human approval of this screen and its revisions.',
  'design.screen.elements': 'List the screen revision, stable data-agent-element handles and whether each supports leaf text edits.',
  'design.screen.lint': 'Check authored screen markup, token usage and hotspot references. Reports source and browser check coverage.',
  'design.screen.inspect': 'Inspect a handled element’s authored inline CSS, board token references and matches, handled ancestry and component instance.',
  'design.screen.layout': 'Read authored layout, recognized constraint anchors and optional measured boxes for one handle or the whole screen.',
  'design.screen.setLayout': 'Set a handled element’s stack, grid or block layout and optionally its child sizing using bounded CSS values.',
  'design.screen.setConstraints': 'Set absolute horizontal and vertical pins within a CSS containing block, or reset pins with static or relative positioning.',
  'design.screen.patchElement': 'Edit escaped leaf text or allowlisted layout and spacing styles by stable handle.',
  'design.screen.setViewport': 'Set a screen viewport width in CSS pixels without changing board geometry.',
  'design.screen.setGrid': 'Replace screen layout grids in document CSS pixels. Send an empty array to clear grids.',
  'design.screen.setGuides': 'Replace screen alignment guides in document CSS pixels. Send an empty array to clear guides.',
  'design.component.create': 'Create a board-local linked text or HTML definition with typed properties, optionally attaching it to a screen element.',
  'design.component.update': 'Update a board-local definition and re-materialize its instances and swap dependents, keeping their property values.',
  'design.component.bind': 'Attach an existing board-local component to an element with optional text override and property values.',
  'design.component.detach': 'Unlink an existing instance while preserving its saved HTML.',
  'design.component.setProps': 'Set the property values of one instance, using board-local component IDs for swap slots.',
  'design.component.resetProps': 'Clear selected instance property overrides so those slots use their component defaults.',
  'design.component.addVariant': 'Add an exact row to a board-local HTML component’s variant matrix.',
  'design.component.removeVariant': 'Remove a variant row that no linked instance selects.',
  'design.component.setVariant': 'Select an exact variant for one linked instance, or send null to restore its base HTML with the same overrides.',
  'design.component.list': 'List board-local component definitions and variant matrices, instances and explicit overrides.',
  'design.token.list': 'List board-local typed CSS variable tokens.',
  'design.token.set': 'Set a named board-local CSS variable with a color, length or number value.',
  'design.board.arrange': 'Arrange board screens, reference images and marks by ID, through the same revision fence as dragging.',
  'design.board.saveLayout': 'Save human board-item layout and free drawing JSON together. Requires the host to authorize direct editing.',
  'design.export.png': 'Render a pinned screen or host-composed board to an opaque PNG artifact reference.',
  'design.export.pdf': 'Render a pinned screen or host-composed board to an opaque PDF artifact reference.',
  'design.export.svg': 'Export a pinned screen snapshot SVG to an opaque artifact reference.',
  'design.markup.capture': 'Render a pinned screen to a full-page PNG reference with CSS-pixel geometry, scale and truncation.',
};

const readOnly: ReadonlySet<DesignCommandId> = new Set([
  'design.checkpoint.list', 'design.checkpoint.diff', 'design.flow.read',
  'design.screen.lint',
  'design.screen.elements', 'design.screen.inspect', 'design.screen.layout', 'design.component.list', 'design.token.list',
]);

function commandInput({ toolId, raw }: { toolId: DesignCommandId; raw: unknown }): Input {
  const input = record(raw);
  only(input, Object.keys(designCommandSchemas[toolId].properties));
  id(input, 'boardId');
  return input;
}

function bindRestore({ policy, now, approvalMs }: { policy: ToolPolicy; now: () => number; approvalMs: number }): {
  policy: ToolPolicy; verify: (context: ToolExecutionContext) => void;
} {
  const bindings = new WeakMap<object, { principalId: string; expiresAt: number }>();
  return {
    policy: {
      authorize: request => {
        const input = commandInput({ toolId: restoreId, raw: request.input });
        id(input, 'checkpointId');
        revision(input);
        // Executor gives the authorization, confirmation and handler the same normalized object.
        // Freeze its primitive target fields before approval so a pending dialog cannot retarget it.
        bindings.set(Object.freeze(input), { principalId: request.principal.id, expiresAt: now() + approvalMs });
        return policy.authorize(request);
      },
    },
    verify: context => {
      const input = record(context.input);
      const binding = bindings.get(input);
      bindings.delete(input);
      if (binding?.principalId !== context.principal.id) invalid('The restore target does not match this approval principal.');
      if (now() >= binding.expiresAt) invalid('The restore approval expired. Read the current revision and request approval again.');
    },
  };
}

function removalInput({ input }: { input: Input }) {
  // Validate the normalized primitives before showing a confirmation prompt.
  const validated = commandInput({ toolId: removeId, raw: input });
  id(validated, 'screenId');
  revision(validated);
  number(validated, 'screenRevision', { min: 0, max: Number.MAX_SAFE_INTEGER, integer: true });
  return { input: validated, notes: [] };
}

function bindRemoval({ policy, now, approvalMs }: { policy: ToolPolicy; now: () => number; approvalMs: number }) {
  // A separate map per registration scopes approval to this tool and canvas.
  const bindings = new WeakMap<object, { principalId: string; expiresAt: number }>();
  return {
    policy: {
      authorize: request => {
        const input = record(request.input);
        // Policy, confirmation and execution share the normalized input in ToolExecutor.
        bindings.set(Object.freeze(input), { principalId: request.principal.id, expiresAt: now() + approvalMs });
        return policy.authorize(request);
      },
    } satisfies ToolPolicy,
    verify: (context: ToolExecutionContext) => {
      const input = record(context.input);
      const binding = bindings.get(input);
      // Consume even a mismatched or expired binding so it cannot be retried.
      bindings.delete(input);
      const screenId = diagnosticLabel(id(input, 'screenId'));
      // The executor carries the authorized principal across the human wait.
      if (binding?.principalId !== context.principal.id) {
        rejectInput('canvas.approval.target', `Removal approval does not cover screen ${screenId} for this principal.`);
      }
      // The handler must still fence approval after waiting for the human response.
      if (now() >= binding.expiresAt) {
        rejectInput('canvas.approval.expired', `Removal approval for ${screenId} expired. Request it again.`);
      }
    },
  };
}

function confirmation(toolId: DesignCommandId, options: Parameters<typeof bindRestore>[0]) {
  // Removal and restore have disjoint one-use bindings even on the same board.
  if (toolId === restoreId) return bindRestore(options);
  if (toolId === removeId) return { ...bindRemoval(options), normalizeInput: removalInput };
  return undefined;
}

function registration({ toolId, dependencies, approvalMs, screenIds }: {
  toolId: DesignCommandId; dependencies: DesignCanvasDependencies; approvalMs: number; screenIds: CanvasDesignCommandPorts['ids'] | undefined;
}): ToolRegistration {
  const approval = confirmation(toolId, { policy: dependencies.policy, now: dependencies.now ?? Date.now, approvalMs });
  const isRead = readOnly.has(toolId);
  return {
    descriptor: {
      id: toolId, description: descriptions[toolId], inputSchema: designCommandSchemas[toolId],
      readOnly: isRead, sideEffects: isRead ? 'none' : 'mutates-durable-state',
      ...(approval ? { requiresConfirmation: true } : {}),
    },
    policy: approval?.policy ?? dependencies.policy,
    // Removal validates all confirmation fields before the executor enters policy.
    ...(approval && 'normalizeInput' in approval ? { normalizeInput: approval.normalizeInput } : {}),
    handler: async context => {
      context.signal.throwIfAborted();
      approval?.verify(context);
      const input = commandInput({ toolId, raw: context.input });
      const boardId = id(input, 'boardId');
      const turn = { boardId, principal: context.principal, run: context.run };
      const board = await readBoard({ dependencies, boardId, signal: context.signal });
      return commands[toolId]({ dependencies, board, input, turn, context, ...(screenIds && { screenIds }) });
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

export interface DesignCanvasOptions {
  /** Maximum HTML code units for host screen.add and screen.update commands. Defaults to 16,000. */
  readonly screenHtmlMaxLength?: number;
  readonly restoreApprovalMs?: number;
  readonly designCommands?: CanvasDesignCommandPorts;
}

export function createDesignCanvas(dependencies: DesignCanvasDependencies, options: DesignCanvasOptions & { designCommands: CanvasDesignCommandPorts }): DesignCanvas & { commands: CanvasDesignCommands };
export function createDesignCanvas(dependencies: DesignCanvasDependencies, options?: DesignCanvasOptions): DesignCanvas;
export function createDesignCanvas(dependencies: DesignCanvasDependencies, { restoreApprovalMs = 120_000, designCommands, screenHtmlMaxLength }: DesignCanvasOptions = {}): DesignCanvas {
  if (typeof dependencies.policy?.authorize !== 'function') invalid('A host authorization policy is required for design commands.');
  if (!Number.isSafeInteger(restoreApprovalMs) || restoreApprovalMs < 1) invalid('The restore approval window must be a positive duration.');
  validateScreenHtmlLimit(screenHtmlMaxLength);
  const keys = Object.keys(designCommandSchemas) as DesignCommandId[];
  const screenIds = designCommands?.ids;
  const registrations = keys.filter(toolId => available({ toolId, dependencies, screenIds }))
    .map(toolId => registration({ toolId, dependencies, approvalMs: restoreApprovalMs, screenIds }));
  return {
    registrations,
    ...(designCommands ? { commands: bindCanvasDesignCommands(dependencies, designCommands, screenHtmlMaxLength) } : {}),
    register: ({ registry }) => { registrations.forEach(entry => registry.register(entry)); },
    finishTurn: turn => dependencies.store.finishTurn(turn),
  };
}

function validateScreenHtmlLimit(limit?: number): void {
  // An invalid configured limit must not accidentally disable validation.
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) invalid('The screen HTML limit must be a positive integer.');
}

const variantWrites: ReadonlySet<DesignCommandId> = new Set([
  'design.component.addVariant', 'design.component.removeVariant', 'design.component.setVariant',
]);

const lifecycleTools: ReadonlySet<DesignCommandId> = new Set(['design.screen.create', 'design.screen.duplicate', 'design.screen.explore', removeId]);

function available({ toolId, dependencies, screenIds }: {
  toolId: DesignCommandId; dependencies: DesignCanvasDependencies; screenIds: CanvasDesignCommandPorts['ids'] | undefined;
}): boolean {
  // Lifecycle tools share the host ID allocator and the revision fence.
  if (lifecycleTools.has(toolId)) return typeof screenIds?.newId === 'function';
  // Variant writes validate authored slots and need the rich HTML analyzer.
  if (variantWrites.has(toolId)) return typeof dependencies.html.analyze === 'function';
  // PNG and PDF renderers do not necessarily support the independent SVG capability.
  if (toolId === 'design.export.svg') return typeof dependencies.render?.renderSvg === 'function' && Boolean(dependencies.output);
  if (toolId.startsWith('design.export.') || toolId === 'design.markup.capture') return Boolean(dependencies.render && dependencies.output);
  return true;
}
