/** @file The observability page: its tabs, time ranges and the panels a host adds.
 * Draft, see `./index.ts`. */
import type { TraceClearResult } from '../observability.js';
import type { ServerLogFilters, ServerLogsResult } from '../site/platform-server-logs.js';
import type { ObservabilityExportStatus } from './exporter.js';
import type { ObservabilityUiSlots } from './slots.js';
import type { ObservabilityBaselineWriter } from './version-comparison.js';
import type { ObservabilityLosses, ObservabilityReader } from './store.js';

/** The tabs the module brings. */
export type ObservabilityTabId =
  | 'overview' | 'pages' | 'server' | 'database' | 'ai' | 'outside' | 'jobs' | 'errors'
  | 'resources' | 'startup' | 'product-usage' | 'export' | 'comparison';

/** A call an assistant had no registered tool for, or did with a built-in one instead. Redacted:
 * never tool output or file content. */
export interface ObservabilityToolGap {
  readonly type: 'tool_gap' | 'native_tool_used';
  readonly id: string;
  readonly at: string;
  readonly runId: string;
  readonly provider: string;
  readonly toolUsed: string;
  readonly summary: string;
  readonly gapLine: string | null;
}

/** What the page reads, over HTTP or directly. Every read is optional: a tab whose reads are all
 * absent is left out, and a missing read inside a tab says "not recorded". */
export interface ObservabilityPageData extends Partial<ObservabilityReader>, Partial<ObservabilityBaselineWriter> {
  readonly clearTrace?: () => Promise<TraceClearResult>;
  readonly readServerLogs?: (filters?: ServerLogFilters) => Promise<ServerLogsResult>;
  /** Project audit entries to the fields the observability page uses. */
  readonly readToolGaps?: () => Promise<readonly ObservabilityToolGap[]>;
  readonly readExportStatus?: () => Promise<readonly ObservabilityExportStatus[]>;
  readonly readLosses?: () => Promise<ObservabilityLosses>;
}

export interface ObservabilityTimeRange {
  readonly id: string;
  /** Passed through the host's `translate`. */
  readonly label: string;
  /** `null` is everything: the page sends `since: 0`, because a reader given no `since` answers for
   * the last 24 hours. */
  readonly durationMs: number | null;
}

/** What the person has picked. `since` is always set, for the reason above. */
export interface ObservabilityScope {
  readonly rangeId: string;
  readonly since: number;
  readonly until?: number;
  readonly appVersion?: string;
  readonly arch?: string;
  readonly computerFamily?: string;
}

export interface ObservabilityPanelContext<Node> {
  readonly scope: ObservabilityScope;
  readonly data: ObservabilityPageData;
  readonly slots: ObservabilityUiSlots<Node>;
  readonly openTab: (id: string) => void;
  readonly locale?: string | undefined;
}

/** One block inside a tab. The module's own panels have the same shape as a host's. */
export interface ObservabilityPanel<Node> {
  readonly id: string;
  readonly title?: string;
  /** Rendered as a component, so it may use hooks. */
  readonly Panel: (context: ObservabilityPanelContext<Node>) => Node;
}

export interface ObservabilityTab<Node> {
  readonly id: string;
  readonly label: string;
  /** Older ids that still open this tab, so saved links keep working. */
  readonly formerIds?: readonly string[];
  readonly panels: readonly ObservabilityPanel<Node>[];
  /** Shows one panel at a time, picked from a second row by `title`, instead of stacking them. */
  readonly split?: boolean;
}

/** A tab from the host. An unknown or absent `before` puts it last. */
export interface ObservabilityAddedTab<Node> extends ObservabilityTab<Node> {
  readonly before?: string;
}

/** A panel from the host inside a tab the page already has. */
export interface ObservabilityAddedPanel<Node> extends ObservabilityPanel<Node> {
  readonly tab: string;
  readonly before?: string;
}

/** What a host passes to the page. Only `data` and `slots` are needed. */
export interface ObservabilityPageOptions<Node> {
  readonly arch?: string;
  readonly computerFamily?: string;
  readonly data: ObservabilityPageData;
  readonly slots: ObservabilityUiSlots<Node>;
  /** The module's tabs to show, in this order. Absent shows every tab that has something to read. */
  readonly tabs?: readonly ObservabilityTabId[] | undefined;
  /** Replaces a tab's label. */
  readonly labels?: Readonly<Partial<Record<ObservabilityTabId, string>>> | undefined;
  readonly addedTabs?: readonly ObservabilityAddedTab<Node>[] | undefined;
  readonly addedPanels?: readonly ObservabilityAddedPanel<Node>[] | undefined;
  /** Ids of single panels to leave out of tabs that stay. An unknown id is ignored. */
  readonly hiddenPanels?: readonly string[] | undefined;
  /** Absent uses the module's own ranges. */
  readonly ranges?: readonly ObservabilityTimeRange[] | undefined;
  readonly defaultTab?: string | undefined;
  /** The open tab, when the host keeps it (in the address, say). Pair it with `onTabChange`. A tab
   * with a second row is addressed as `tab/sub`, such as `ai/tokens`. */
  readonly activeTab?: string | undefined;
  readonly onTabChange?: ((id: string) => void) | undefined;
  /** For numbers and times. Absent is the reader's own locale. */
  readonly locale?: string | undefined;
  readonly defaultRange?: string | undefined;
}
