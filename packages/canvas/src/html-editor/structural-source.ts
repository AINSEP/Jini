import type { Component, CssRule, Editor } from '../adapters/grapesjs/types.js';
import type { HtmlEditorSourceRangePort, StructuralSourceNode } from './source-splice.js';

type Group = { readonly gaps: string[]; readonly trailing: string };
type ModelShell = { readonly opening: string; readonly closing: string };
type Snapshot = {
  readonly source: StructuralSourceNode;
  readonly markup: string;
  readonly inner?: { readonly group: Group; readonly shell: ModelShell; readonly start: number; readonly end: number };
};

const whitespace = /^[\t\n\f\r ]*$/u;

function composedCss(editor: Editor): string {
  const rules = editor.getCss({ json: true, avoidProtected: true, keepUnusedStyles: true }) as unknown as CssRule[];
  return rules.map(rule => rule.toCSS()).join('');
}

function modelTag(component: Component): string {
  return String(component.get?.('sourceTagName') ?? component.tagName).toLowerCase();
}

function modelMatches(component: Component, source: StructuralSourceNode): boolean {
  if (source.kind === 'element') return source.tagName === modelTag(component);
  return component.is(source.kind === 'text' ? 'textnode' : 'comment');
}

function modelChildren(parent: Component): Component[] {
  return parent.components().models.filter(child => !child.is('textnode') || !whitespace.test(child.toHTML()));
}

function sourceChildren(html: string, nodes: readonly StructuralSourceNode[]): StructuralSourceNode[] {
  return nodes.filter(node => node.kind !== 'text' || !whitespace.test(html.slice(node.outerStart, node.outerEnd)));
}

function modelShell(component: Component, markup: string): ModelShell | undefined {
  const closing = `</${component.tagName}>`;
  const inner = component.getInnerHTML();
  // Non-standard exporters can replace an entire node. Descendants of those nodes cannot be replayed separately.
  if (!markup.endsWith(inner + closing)) return undefined;
  return { opening: markup.slice(0, markup.length - inner.length - closing.length), closing };
}

function captureSnapshot(
  component: Component, source: StructuralSourceNode, html: string, snapshots: Map<Component, Snapshot>,
): void {
  const markup = component.toHTML();
  const content = source.kind === 'element' ? source.content : undefined;
  const shell = content && modelShell(component, markup);
  // Opaque source atoms and nodes with no model-aligned interior are still reusable as whole sections.
  const group = content && shell && captureGroup({ html, ...content, parent: component, snapshots });
  const inner = content && shell && group ? { start: content.start, end: content.end, shell, group } : undefined;
  snapshots.set(component, { source, markup, ...(inner && { inner }) });
}

function captureGroup({ html, children, start, end, parent, snapshots }: {
  html: string; children: readonly StructuralSourceNode[]; start: number; end: number;
  parent: Component; snapshots: Map<Component, Snapshot>;
}): Group | undefined {
  const nodes = sourceChildren(html, children);
  const models = modelChildren(parent);
  // A one-to-one positional match establishes identity before the editor tree can move any nodes.
  if (nodes.length !== models.length || nodes.some((node, index) => !modelMatches(models[index]!, node))) return undefined;
  let offset = start;
  const gaps = nodes.map(node => {
    const gap = html.slice(offset, node.outerStart);
    offset = node.outerEnd;
    return gap;
  });
  const trailing = html.slice(offset, end);
  // Parsing can discard source tokens, for example an ignored closing tag. Those bytes cannot move safely.
  if (![...gaps, trailing].every(gap => whitespace.test(gap))) return undefined;
  nodes.forEach((node, index) => captureSnapshot(models[index]!, node, html, snapshots));
  return { gaps, trailing };
}

function renderNode(html: string, snapshots: Map<Component, Snapshot>, component: Component): string {
  const markup = component.toHTML();
  const previous = snapshots.get(component);
  // A node created in the editor has no original source range.
  if (!previous) return markup;
  const { source, inner } = previous;
  if (markup === previous.markup) return html.slice(source.outerStart, source.outerEnd);

  const shell = inner && modelShell(component, markup);
  // Use model output for text edits and opaque or remodeled nodes.
  if (!inner || !shell) return markup;
  const opening = shell.opening === inner.shell.opening ? html.slice(source.outerStart, inner.start) : shell.opening;
  const closing = shell.closing === inner.shell.closing ? html.slice(inner.end, source.outerEnd) : shell.closing;
  return opening + renderGroup(html, snapshots, component, inner.group) + closing;
}

function renderGroup(html: string, snapshots: Map<Component, Snapshot>, parent: Component, group: Group): string {
  // Retain editor-owned text when rich-text editing replaced the original child collection.
  const models = modelChildren(parent);
  if (!parent.components().models.length && parent.getInnerHTML()) return parent.getInnerHTML();
  const { gaps, trailing } = group;
  const output = models.map((model, index) => (gaps[index] ?? '') + renderNode(html, snapshots, model));
  return output.join('') + gaps.slice(output.length).join('') + trailing;
}

/** Preserves authored bytes when source-aligned model nodes move, are added, or are removed. */
export function captureStructuralSource(
  { editor, html, sourceRanges }: { editor: Editor; html: string; sourceRanges: HtmlEditorSourceRangePort },
): (() => string | undefined) | undefined {
  const parent = editor.getWrapper();
  const children = sourceRanges.indexStructuralSource?.({ html });
  // Custom adapters can omit structural ranges and use the editor's regular export.
  if (!parent || !children || !parent.components().models.every(model => typeof model.toHTML === 'function')) return undefined;
  const snapshots = new Map<Component, Snapshot>();
  const group = captureGroup({ html, children, start: 0, end: html.length, parent, snapshots });
  if (!group) return undefined;
  const originalCss = composedCss(editor);
  return () => {
    // Use the composed export if the stylesheet changed during the same editing session.
    if (composedCss(editor) !== originalCss) return undefined;
    return renderGroup(html, snapshots, parent, group);
  };
}
