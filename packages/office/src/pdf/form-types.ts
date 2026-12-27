import type { PdfSigningRect } from './signing.js';

export type PdfValue = string | boolean | readonly string[] | null;

export interface PdfFormWidget extends PdfSigningRect {
  readonly page: number;
  readonly label?: string | undefined;
  /** Exact export value for a radio widget, not its display label. */
  readonly option?: string | undefined;
  readonly optionLabel?: string | undefined;
}

export interface PdfField {
  /** Canonical index used for a generic label when the PDF supplies none. */
  readonly labelSource?: 'document' | 'fallback';
  readonly alternateName?: string | undefined;
  readonly name: string;
  readonly label?: string | undefined;
  readonly widgets?: readonly PdfFormWidget[] | undefined;
  readonly type: 'text' | 'checkbox' | 'radio' | 'dropdown' | 'list' | 'button' | 'signature' | 'unknown';
  readonly options: readonly string[];
  readonly optionLabels?: readonly string[] | undefined;
  readonly value: PdfValue;
  readonly required: boolean;
  readonly readOnly: boolean;
  readonly multiple?: boolean;
  readonly maxLength?: number | undefined;
  readonly multiline?: boolean;
  readonly password?: boolean;
  readonly editable?: boolean;
}

/** Positions are fractions of the rotated page from the top-left, like signing field bounds. */
export interface PdfLayoutText { readonly text: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export const pdfLinePageSize = 200;

// A printed checkbox is listed too: its `y` is the bottom edge, and it is the only kind with a `height`.
/** A blank to write on: an underscore run in the text, or a thin painted rule. `y` is the line itself. */
export interface PdfLayoutLine { readonly source: 'underscore' | 'rule' | 'checkbox'; readonly height?: number; readonly x: number; readonly y: number; readonly width: number; readonly near?: string; readonly blank?: string;
  /** Index of an underscore blank within its own text run, even when the line window starts later. */
  readonly blankIndex?: number }
export interface PdfPageLayout {
  readonly page: number;
  readonly height?: number;
  readonly text: readonly PdfLayoutText[];
  readonly lines: readonly PdfLayoutLine[];
  /** How many more blank lines the page has than `lines` lists. */
  readonly omittedLines?: number;
  /** Blank lines before the listed window. In a paged layout, omittedLines counts the lines after it. */
  readonly skippedLines?: number;
  /** Uncapped text boxes for placement. Underscore writing guides are excluded. */
  readonly placementText?: readonly PdfSigningRect[];
}
