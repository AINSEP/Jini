/** @file The interface parts a host lends to the observability page. Draft, see `./index.ts`.
 *
 * Core has no React, so `Node` stands for whatever the host's framework renders (`ReactNode`). */
import type { Translate } from '../../text/dictionary-translator.js';
import type { ChartSpec } from '../charts.js';
import type { TableData } from '../table.js';

/** A component taking `Props`. The page renders it as an element, so it may use hooks. */
export type ObservabilitySlot<Props, Node> = (props: Props) => Node;

/** A figure to show. A slot must mark an estimated one, and show `null` as "not known", not `0`. */
export interface ObservabilityFigure {
  readonly value: number | string | null;
  readonly unit?: 'ms' | 'bytes' | 'usd' | 'percent' | 'count';
  /** Always stated, so a page cannot forget to. */
  readonly estimated: boolean;
}

export interface ObservabilityTableProps {
  readonly caption: string;
  readonly data: TableData;
  /** Translated heading and unit per `data.columns` entry, in the same order. */
  readonly columns: readonly { readonly label: string; readonly unit?: ObservabilityFigure['unit'] }[];
  /** Cells holding an estimate, as row and column indexes into `data`. */
  readonly estimatedCells?: readonly { readonly row: number; readonly column: number }[];
  /** Shown instead of rows. Says whether nothing happened or nothing was recorded. */
  readonly emptyText: string;
  /** Present when a row opens a detail view. */
  readonly onOpenRow?: (rowIndex: number) => void;
}

export interface ObservabilityCardProps<Node> {
  readonly title: string;
  readonly figure?: ObservabilityFigure;
  readonly note?: string;
  readonly tone?: 'neutral' | 'warning' | 'problem';
  readonly children?: Node;
}

export interface ObservabilityChartProps {
  readonly spec: ChartSpec;
  /** Keys of `spec.series` that hold estimates. */
  readonly estimatedSeries?: readonly string[];
  readonly emptyText: string;
}

/** What to ask before something that cannot be undone. All text is already translated. */
export interface ObservabilityConfirmRequest {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
}

/** Everything the page needs from the host's own interface kit. */
export interface ObservabilityUiSlots<Node> {
  readonly translate: Translate;
  readonly Table: ObservabilitySlot<ObservabilityTableProps, Node>;
  readonly Card: ObservabilitySlot<ObservabilityCardProps<Node>, Node>;
  readonly Chart: ObservabilitySlot<ObservabilityChartProps, Node>;
  /** Asks the person; `true` only when they agreed. Without it the page leaves out the button that
   * clears recorded data. */
  readonly confirm?: (request: ObservabilityConfirmRequest) => Promise<boolean>;
}
