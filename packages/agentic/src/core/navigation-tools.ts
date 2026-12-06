import { ToolInputError } from '@jini-ai/core';
import { findCapabilityInputError } from '@jini-ai/core/contracts/capabilities';
import type { JsonValue } from '@jini-ai/core/primitives';
import type { AcknowledgePageSelection, PageSelectionAcknowledgement } from '@jini-ai/core/contracts/site/agentic-dom';
import { normalizeAgentLabel } from './guards.js';
import { NAVIGATION_CAPABILITIES } from './page-capabilities.js';

export interface NavigationPage {
  readonly id: string;
  readonly label: string;
  readonly section: string;
  readonly description: string;
}

export interface NavigationTarget {
  readonly page: string;
  readonly item?: string;
  readonly tab?: string;
}

export interface PageContext {
  readonly route: string;
  readonly tab: string | null;
  readonly openRecord: JsonValue;
  readonly selection: JsonValue;
  readonly visibleItems: readonly { readonly id: string; readonly position: number }[];
}

export type NavigationErrorCode = 'unknown_page' | 'unknown_item' | 'invalid_tab';

export type NavigationOpenResult =
  | ({ readonly ok: true; readonly selection?: PageSelectionAcknowledgement } & NavigationTarget)
  | { readonly ok: false; readonly error: { readonly code: NavigationErrorCode; readonly reason: string; readonly validIds: readonly string[] } };

type HostOpenResult =
  | { readonly ok: true; readonly entityId?: string; readonly selection?: PageSelectionAcknowledgement }
  | { readonly ok: false; readonly code: NavigationErrorCode; readonly validIds: readonly string[] };

type MaybePromise<T> = T | Promise<T>;
type NavigationExecutionOptions = { readonly signal?: AbortSignal };

export interface NavigationPorts {
  /** Pages this surface may open by ID, scoped to the current user. */
  listPages(): MaybePromise<readonly NavigationPage[]>;
  /** Validate item and tab IDs before moving. Resolve only after the page and requested target are in view. */
  openPage(target: NavigationTarget, options?: NavigationExecutionOptions): MaybePromise<HostOpenResult>;
  /** Being in view is not proof of selection. Observe only when the driver did not already do so. */
  readonly acknowledgeSelection?: AcknowledgePageSelection;
  /** Publish only context that may be shared with the assistant, not raw component state. */
  readContext(): MaybePromise<PageContext>;
}

export interface NavigationTools {
  readonly capabilities: typeof NAVIGATION_CAPABILITIES;
  readonly capabilityIds: readonly string[];
  execute(
    required: { readonly capabilityId: string; readonly input: Record<string, unknown> },
    options?: NavigationExecutionOptions,
  ): Promise<readonly NavigationPage[] | NavigationOpenResult | PageContext>;
}

const REFUSAL_REASON: Record<NavigationErrorCode, string> = {
  unknown_page: 'That page is not available.',
  unknown_item: 'That item is not available on this page.',
  invalid_tab: 'That tab is not available on this page.',
};

function refuse({ code, validIds }: { code: NavigationErrorCode; validIds: readonly string[] }): NavigationOpenResult {
  return { ok: false, error: { code, reason: REFUSAL_REASON[code], validIds } };
}

function projectPage({ id, label, section, description }: NavigationPage): NavigationPage {
  return { id, label, section, description };
}

function projectContext({ route, tab, openRecord, selection, visibleItems }: PageContext): PageContext {
  return { route, tab, openRecord, selection, visibleItems: visibleItems.map(({ id, position }) => ({ id, position })) };
}

async function openListedPage(
  { ports, target }: { ports: NavigationPorts; target: NavigationTarget },
  options: NavigationExecutionOptions = {},
): Promise<NavigationOpenResult> {
  const pages = await ports.listPages();
  options.signal?.throwIfAborted();
  const validIds = pages.map(({ id }) => id);
  if (!validIds.includes(target.page)) return refuse({ code: 'unknown_page', validIds });
  const opened = await ports.openPage(target, options);
  // Expected refusals are structured output because a relay may flatten thrown errors to text.
  if (!opened.ok) return refuse(opened);
  options.signal?.throwIfAborted();
  if (target.item === undefined) return { ok: true, ...target };
  return openedItemResult({ ports, target, opened, item: target.item }, options);
}

async function openedItemResult(
  { ports, target, opened, item }: { ports: NavigationPorts; target: NavigationTarget; opened: Extract<HostOpenResult, { ok: true }>; item: string },
  options: NavigationExecutionOptions = {},
): Promise<NavigationOpenResult> {
  const selection = opened.selection ?? await acknowledgeOpenedItem({ ports, page: target.page, entityId: opened.entityId ?? item });
  options.signal?.throwIfAborted();
  return { ok: true, ...target, selection };
}

function acknowledgeOpenedItem(
  { ports, page, entityId }: { ports: NavigationPorts; page: string; entityId: string },
): MaybePromise<PageSelectionAcknowledgement> {
  return ports.acknowledgeSelection?.({ page, entityId }) ?? 'unsupported';
}

function resolveNavigationCapability(
  { capabilityId, input }: { capabilityId: string; input: Record<string, unknown> },
): (typeof NAVIGATION_CAPABILITIES)[number] {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new ToolInputError({ message: 'Pass an object containing the navigation tool arguments.' });
  }
  const capability = NAVIGATION_CAPABILITIES.find(({ id }) => id === capabilityId);
  if (!capability) throw new ToolInputError({ message: 'That tool is not a navigation capability.' });
  const issue = findCapabilityInputError({ capability, input });
  if (issue) throw new ToolInputError({ message: `${capabilityId}: ${normalizeAgentLabel({ raw: issue }).text}` });
  return capability;
}

/** Bind the shared navigation manifest to one host surface. No app routes are inferred from IDs. */
export function createNavigationTools(
  { ports }: { ports: NavigationPorts },
  _options = {},
): NavigationTools {
  return {
    capabilities: NAVIGATION_CAPABILITIES,
    capabilityIds: NAVIGATION_CAPABILITIES.map(({ id }) => id),
    async execute({ capabilityId, input }, options = {}) {
      options.signal?.throwIfAborted();
      const capability = resolveNavigationCapability({ capabilityId, input });

      switch (capability.id) {
        case 'navigation.list': return (await ports.listPages()).map(projectPage);
        case 'page.context': return projectContext(await ports.readContext());
        // The shared manifest check above enforces exactly these string fields before dispatch.
        case 'navigation.open': return openListedPage({ ports, target: { ...input } as typeof input & NavigationTarget }, options);
      }
    },
  };
}
