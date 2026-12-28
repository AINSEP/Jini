/**
 * An element's position among its ancestors' **element-only** children, ignoring text nodes,
 * comments, and `style`/`script` elements at every level. `[0, 1]` means "the second element
 * child of the first element child of the fragment root".
 */
export type ElementPath = readonly number[];

/** One element's source byte range, as located in the original HTML string that was indexed. */
export interface ElementSourceRange {
  /** Byte offset of the first character of the element's inner content (just after `startTag`). */
  readonly start: number;
  /** Byte offset just past the element's inner content (just before `endTag`, if any). */
  readonly end: number;
  /** The element's tag name, so a caller can detect drift between what it expects and what parsed. */
  readonly tagName: string;
}

/** Verified offsets are JS string indexes (UTF-16), suitable for slice and textarea selection. */
export interface ElementOuterRange {
  readonly outerStart: number;
  readonly outerEnd: number;
  readonly openingEnd: number;
}

/** Source tree shared by block detection and preparation; raw atoms never consume a splice slot. */
export interface SourceElement {
  readonly tagName: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly path: ElementPath | null;
  readonly outerRange: ElementOuterRange | null;
  readonly sourceSupported: boolean;
  readonly children: readonly SourceElement[];
}

/** Explicit bytes of a source node, in the parser's child order. */
export type StructuralSourceNode = {
  readonly outerStart: number;
  readonly outerEnd: number;
} & (
  | { readonly kind: 'text' | 'comment' }
  | {
    readonly kind: 'element';
    readonly tagName: string;
    readonly content?: { readonly start: number; readonly end: number; readonly children: readonly StructuralSourceNode[] };
  }
);

/** Canonical string key for a path, for use as a `Map` key (`Map<pathKey({ path }), ...>`). */
export function pathKey({ path }: { path: ElementPath }, _optional: Record<string, never> = {}): string {
  return path.join('.');
}

/** Indexes the exact input string. Implementations must agree with the editor model's path numbering. */
export interface HtmlEditorSourceRangePort {
  indexElementSourceRanges(required: { html: string }): ReadonlyMap<string, ElementSourceRange>;
  indexStructuralSource?(required: { html: string }): readonly StructuralSourceNode[] | undefined;
  indexSourceElements(required: { html: string }): readonly SourceElement[];
  spliceElementInner(required: { html: string; path: ElementPath; expectedTagName: string; newInner: string }): string | null;
}
