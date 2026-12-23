import {
  detectEditorBlocks as detect, findEditorBlockOpening as findOpening, prepareEditorSource as prepare,
} from '../../html-editor/editor-blocks.js';
import { serializeEditorSource as serialize } from '../../html-editor/editor-serialization.js';
import { registerProtectedElementType as register } from '../../html-editor/protected-elements.js';
import { parse5SourceRanges } from '../parse5/source-ranges.js';

export function detectEditorBlocks(required: { html: string }, optional: Parameters<typeof detect>[1] = {}): ReturnType<typeof detect> {
  return detect({ ...required, sourceRanges: parse5SourceRanges }, optional);
}

export function prepareEditorSource(required: { html: string }, optional: Parameters<typeof prepare>[1] = {}): ReturnType<typeof prepare> {
  return prepare({ ...required, sourceRanges: parse5SourceRanges }, optional);
}

export function findEditorBlockOpening(
  required: Omit<Parameters<typeof findOpening>[0], 'sourceRanges'>, _optional: object = {},
): { start: number; end: number; openingTag: string } | undefined {
  const range = findOpening({ ...required, sourceRanges: parse5SourceRanges });
  // Admin's host kit consumes the original tag text, not a parser-normalized tag.
  return range && { ...range, openingTag: required.html.slice(range.start, range.end) };
}

export function registerProtectedElementType(
  required: Omit<Parameters<typeof register>[0], 'sourceRanges'>, optional: Parameters<typeof register>[1] = {},
): void {
  register({ ...required, sourceRanges: parse5SourceRanges }, optional);
}

export function serializeEditorSource(
  required: Omit<Parameters<typeof serialize>[0], 'sourceRanges'>, optional: Parameters<typeof serialize>[1] = {},
): string {
  return serialize({ ...required, sourceRanges: parse5SourceRanges }, optional);
}
