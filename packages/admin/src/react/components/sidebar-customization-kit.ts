import type { CapabilityDef } from '@jini-ai/core/contracts/capabilities';
import type { ComponentType, HTMLAttributes, ReactNode } from 'react';

export type SidebarOrderLayout = readonly { readonly id: string; readonly items: readonly string[] }[];
export interface SidebarOrder {
  readonly version: 1;
  readonly groups: SidebarOrderLayout;
}

type Position = 'before' | 'after';
export type SidebarSortCommand =
  | { readonly type: 'move-group'; readonly group: string; readonly anchor: string; readonly position: Position }
  | { readonly type: 'move-item'; readonly item: string; readonly group: string; readonly anchor?: string | undefined; readonly position?: Position | undefined }
  | { readonly type: 'reset' };

export type SidebarTranslate = (key: string, vars?: Record<string, string>) => string;

interface SortableRows {
  readonly id: string;
  readonly label: string;
  readonly children?: ReactNode;
}

interface SortableList {
  readonly order: SidebarOrder;
  readonly label: string;
  readonly disabled?: boolean;
  readonly translate?: SidebarTranslate | undefined;
  readonly onOrderChange: (order: SidebarOrder, info: { command: SidebarSortCommand }) => void;
  readonly children?: ReactNode;
}

/** Host composition of the UI package's sortable model, React adapter and existing write lane. */
export interface SidebarCustomizationKit {
  readonly emptySortableOrder: () => SidebarOrder;
  readonly parseSortableOrder: (required: { stored: unknown }) => SidebarOrder;
  readonly mergeSortableOrder: (required: { saved: SidebarOrder; defaults: SidebarOrderLayout }) => SidebarOrderLayout;
  readonly applySortableCommand: (required: { order: SidebarOrder; defaults: SidebarOrderLayout; command: SidebarSortCommand }) => SidebarOrder;
  readonly SortableGroups: ComponentType<SortableList>;
  readonly SortableGroup: ComponentType<SortableRows & {
    readonly header: ReactNode; readonly collapsed?: boolean; readonly className?: string; readonly itemsProps?: HTMLAttributes<HTMLDivElement>;
  }>;
  readonly SortableItem: ComponentType<SortableRows>;
  readonly useSerialWrites: () => { run<T>(required: { task: () => Promise<T> }): Promise<T> };
}

interface SidebarTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
  readonly execute: (args: Record<string, unknown>) => Promise<unknown>;
  readonly registerOptions?: { readonly signal?: AbortSignal; readonly exposedTo?: readonly string[] };
}

/** The host's existing admin browser-tool projection and registry, scoped to its active session. */
export interface SidebarAgentOptions {
  readonly modelContext: { registerTool(required: { tool: SidebarTool }, options?: SidebarTool['registerOptions']): Promise<void> };
  readonly toWebMcpTools: (required: {
    capabilities: readonly CapabilityDef[];
    execute: (required: { id: string; args: Record<string, unknown> }) => Promise<unknown>;
  }, options: { signal: AbortSignal }) => readonly SidebarTool[];
  readonly isEnabled: () => boolean;
}
