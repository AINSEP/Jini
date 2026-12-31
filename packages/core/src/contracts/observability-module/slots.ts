/** @file The interface parts a host lends to the observability page. Draft, see `./index.ts`.
 *
 * Core has no React, so `Node` stands for whatever the host's framework renders (`ReactNode`). */
import type { Translate } from '../../text/dictionary-translator.js';
import type { ChartSpec } from '../charts.js';
import type { TableData } from '../table.js';

/** A component taking `Props`. The page renders it as an element, so it may use hooks. */
export type ObservabilitySlot<Props, Node> = (props: Props) => Node;

/** A figure to show. A slot must show `null` as "not known", not `0`. */
export interface ObservabilityFigure {
  readonly value: number | string | null;
  readonly unit?: 'ms' | 'bytes' | 'percent' | 'count';
}

export interface ObservabilityColumn {
  readonly label: string;
  readonly unit?: ObservabilityFigure['unit'];
  /** What the heading means, such as `P95`, for a tooltip and a screen reader. */
  readonly hint?: string;
  /** Kept on a narrow screen; the other cells show when a row is opened. */
  readonly primary?: boolean;
  /** Columns with the same `measure` show the same thing, such as a typical and a slow time, so a
   * table shows them in one unit. */
  readonly measure?: string;
  /** Shown as a quiet line under the row's name on a narrow screen, where rows that differ only
   * here would otherwise look the same. */
  readonly underName?: boolean;
  /** Which columns a table too wide for its place moves into the opened row, lowest number first.
   * A column without one stays. The first column has none. */
  readonly dropOrder?: number;
}

export interface ObservabilityCellMark {
  /** `muted` is for a cell that says why there is no figure, or a count of no failures. `problem`
   * on a number should show a sign besides the colour. */
  readonly tone?: 'warning' | 'problem' | 'muted';
  /** More about this cell, for a tooltip. */
  readonly hint?: string;
  /** The same value, shorter, for a narrow screen. `hint` then holds the full one. */
  readonly short?: string;
  /** 0 to 1: how this value compares with the largest in its column, drawn as a small bar. */
  readonly share?: number;
}

export interface ObservabilityTableProps<Node = unknown> {
  readonly caption: string;
  readonly data: TableData;
  /** Translated heading and unit per `data.columns` entry, in the same order. */
  readonly columns: readonly ObservabilityColumn[];
  /** One stable identity per row, in the same order, so that what a person opened stays with its row
   * when the rows are ordered or read again. */
  readonly rowKeys?: readonly string[];
  /** For number formatting. Absent is the reader's own locale. */
  readonly locale?: string;
  /** The column the rows are ordered by. The page orders them; the table only shows which. */
  readonly sort?: { readonly column: number; readonly descending: boolean };
  /** Present when the person can order the rows by a column. */
  readonly onSort?: (column: number) => void;
  /** Sets a cell apart. A colour alone never carries the meaning: the number is still there. */
  readonly mark?: (rowIndex: number, columnIndex: number) => ObservabilityCellMark | undefined;
  /** Shown instead of rows. Says whether nothing happened or nothing was recorded. */
  readonly emptyText: string;
  /** More about one row, shown when it is opened in place. `undefined` for a row with nothing more.
   * A table with no way to open a row may leave it out. */
  readonly rowDetail?: (rowIndex: number) => Node | undefined;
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
  readonly Table: ObservabilitySlot<ObservabilityTableProps<Node>, Node>;
  readonly Card: ObservabilitySlot<ObservabilityCardProps<Node>, Node>;
  readonly Chart: ObservabilitySlot<ObservabilityChartProps, Node>;
  /** Asks the person; `true` only when they agreed. Without it the page leaves out the button that
   * clears recorded data. */
  readonly confirm?: (request: ObservabilityConfirmRequest) => Promise<boolean>;
}
