/**
 * @file The page a DOM page driver may navigate to, and the navigation input/result it answers with.
 *
 * Owner of these declarations; `@jini-ai/agentic` imports them from here and re-exports them from
 * its `core` and `core/dom` entries.
 */
import type { AgentNavigationScreen, ResolvedPageEntity } from './agentic.js';

export interface PageNavigationInput {
  readonly entity?: { readonly type: string; readonly id: string };
  readonly query?: Readonly<Record<string, string>>;
}

export type PageSelectionAcknowledgement = 'confirmed' | 'unconfirmed' | 'unsupported';

/** Observe the exact entity after the host has rendered the destination, without changing the view. */
export type AcknowledgePageSelection = (required: { page: string; entityId: string }) =>
  PageSelectionAcknowledgement | Promise<PageSelectionAcknowledgement>;

export interface PageNavigationResult {
  readonly path: string;
  readonly nextAction?: ResolvedPageEntity['control'];
  readonly selection?: PageSelectionAcknowledgement;
  /** Deferred observation of the resolved target. A route resolution alone proves no selection. */
  readonly acknowledgeSelection?: () => ReturnType<AcknowledgePageSelection>;
}

/** One page a host allows navigation to: its human label, and how to actually get there. */
export interface DomPageDriverPage {
  /** Shown to a caller by `page.find_elements`/`page.navigate`'s refusal message — see
   *  `PageSummary.label` for why this exists at all. */
  readonly label: string;
  readonly navigation?: AgentNavigationScreen;
  readonly navigate: (required: PageNavigationInput) => void | PageNavigationResult | Promise<void | PageNavigationResult>;
}

export type PageDragTarget = { readonly targetHandle: string } | { readonly listHandle: string; readonly index: number };
export type PageDragInput = { readonly handle: string } & PageDragTarget;
export type PageDragMethod = 'host-reorder' | 'keyboard-reorder' | 'drag-events';

/** Optional application reorder command. False means the list has no matching command. */
export type ReorderPageList = (
  required: { readonly handle: string; readonly listHandle: string; readonly index: number },
  options?: { signal?: AbortSignal },
) => boolean | Promise<boolean>;

export interface PageScreenshotInput {
  readonly handle?: string;
  readonly fullPage?: boolean;
}

export type PageScreenshotMime = 'image/png' | 'image/jpeg' | 'image/webp';

export type PageScreenshotCapture = {
  readonly mime: PageScreenshotMime;
  readonly width: number;
  readonly height: number;
} & ({ readonly bytes: Uint8Array; readonly ref?: never } | { readonly ref: string; readonly bytes?: never });

/** Trusted hosts own the pixel scope and must never capture outside their authorized surface. */
export type CapturePageScreenshot = (
  required: PageScreenshotInput,
  options?: { signal?: AbortSignal },
) => Promise<PageScreenshotCapture>;

/** Resolves only the opaque reference just issued by the trusted capture port. */
export type ResolvePageScreenshot = (
  required: { readonly ref: string },
  options?: { signal?: AbortSignal },
) => Promise<Uint8Array>;

export interface PageScreenshotPorts {
  readonly captureScreenshot?: CapturePageScreenshot | undefined;
  readonly resolveScreenshot?: ResolvePageScreenshot | undefined;
}

/** Raw-byte budget before base64 expansion for the existing tool-result image transport. */
export const MAX_PAGE_SCREENSHOT_BYTES = 1_500_000;
