import type { ComponentType, ReactNode } from 'react';
import type { SerialWrites } from '../kit.js';

interface SortableGroupOrder {
  readonly id: string;
  readonly items: readonly string[];
}

export type SortableLayout = readonly SortableGroupOrder[];
export interface SortableOrder {
  readonly version: 1;
  readonly groups: SortableLayout;
}

type Position = 'before' | 'after';
export type SortableCommand =
  | { readonly type: 'move-group'; readonly group: string; readonly anchor: string; readonly position: Position }
  | { readonly type: 'move-item'; readonly item: string; readonly group: string; readonly anchor?: string | undefined; readonly position?: Position | undefined }
  | { readonly type: 'reset' };
export type SortableTranslate = (key: string, vars?: Record<string, string>) => string;

export interface SidebarOrderModel {
  emptySortableOrder(): SortableOrder;
  parseSortableOrder(input: { stored: unknown }): SortableOrder;
  mergeSortableOrder(input: { saved: SortableOrder; defaults: SortableLayout }): SortableLayout;
  applySortableCommand(input: { order: SortableOrder; defaults: SortableLayout; command: SortableCommand }): SortableOrder;
}

interface SortableRowProps {
  id: string;
  label: string;
  children?: ReactNode;
}

/** The host supplies matching model and rendering pieces so admin owns no sortable implementation. */
export interface SidebarCustomizationKit extends SidebarOrderModel {
  readonly SortableGroups: ComponentType<{
    order: SortableOrder;
    label: string;
    onOrderChange: (next: SortableOrder, info: { command: SortableCommand }) => void;
    translate?: SortableTranslate | undefined;
    disabled?: boolean;
    children?: ReactNode;
  }>;
  readonly SortableGroup: ComponentType<SortableRowProps & {
    header: ReactNode;
    collapsed?: boolean;
    className?: string;
    itemsProps?: { id: string; className: string };
  }>;
  readonly SortableItem: ComponentType<SortableRowProps>;
  readonly useSerialWrites: () => SerialWrites;
}
