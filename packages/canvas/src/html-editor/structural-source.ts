import type { Component, Editor } from '../adapters/grapesjs/types.js';
import type { ElementOuterRange, HtmlEditorSourceRangePort } from './source-splice.js';

type Section = { readonly range: ElementOuterRange; readonly modelHtml: string };

const cssOptions = { avoidProtected: true, keepUnusedStyles: true };

function sourceTag(component: Component): string {
  return String(component.get?.('sourceTagName') ?? component.tagName).toLowerCase();
}

function topLevelElements(editor: Editor): Component[] {
  return (editor.getWrapper()?.components().models ?? []).filter(
    component => !component.is('textnode') && !component.is('comment'),
  );
}

function captureSections(html: string, components: Component[], ranges: HtmlEditorSourceRangePort): Map<Component, Section> | undefined {
  const elements = ranges.indexSourceElements({ html });
  // A one-to-one source mapping is required before any original slices can be reused.
  if (!components.length || elements.length !== components.length) return;
  const sections = new Map<Component, Section>();
  let end = 0;
  for (const [index, component] of components.entries()) {
    const element = elements[index];
    const range = element?.outerRange;
    // Reject repaired markup and gaps with text or comments whose position the model can change.
    if (!range || !element.sourceSupported) return;
    // Overlapping ranges or non-whitespace gaps cannot be reassigned to section slots.
    if (range.outerStart < end || html.slice(end, range.outerStart).trim()) return;
    if (element.tagName !== sourceTag(component) || typeof component.toHTML !== 'function') return;
    sections.set(component, { range, modelHtml: component.toHTML() });
    end = range.outerEnd;
  }
  // Trailing text and comments need their own source ranges before they can be moved safely.
  if (html.slice(end).trim()) return;
  return sections;
}

function renderSection(html: string, sections: Map<Component, Section>, component: Component): string {
  const current = component.toHTML();
  const original = sections.get(component);
  // A changed or inserted section needs model output. Unchanged sections retain their exact bytes.
  if (!original || original.modelHtml !== current) return current;
  return html.slice(original.range.outerStart, original.range.outerEnd);
}

/** Preserves unchanged top-level elements when the component tree is reordered or shortened. */
export function captureStructuralSource(
  { editor, html, sourceRanges }: { editor: Editor; html: string; sourceRanges: HtmlEditorSourceRangePort },
): (() => string | undefined) | undefined {
  const sections = captureSections(html, topLevelElements(editor), sourceRanges);
  if (!sections) return;
  const originalCss = editor.getCss(cssOptions);
  const originalGaps: string[] = [];
  let end = 0;
  for (const { range } of sections.values()) {
    originalGaps.push(html.slice(end, range.outerStart));
    end = range.outerEnd;
  }
  return () => {
    // Use the composed export if the stylesheet changed during the same editing session.
    if (editor.getCss(cssOptions) !== originalCss) return;
    const models = editor.getWrapper()!.components().models;
    // A top-level text insertion must go through the regular export so it is never lost.
    if (models.some(model => model.is('comment') || (model.is('textnode') && model.toHTML().trim()))) return;
    const output = topLevelElements(editor).map((component, index) =>
      (originalGaps[index] ?? '') + renderSection(html, sections, component));
    return output.join('') + originalGaps.slice(output.length).join('') + html.slice(end);
  };
}
