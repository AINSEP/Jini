import { Extension, Mark, Node, mergeAttributes } from '@tiptap/core';

const blockTypes = ['paragraph', 'heading'];
const styles = ['title', 'subtitle'];
const spacing = ['1', '1.15', '1.5', '2'];
const alignments = ['left', 'center', 'right', 'justify'];

export const ParagraphOptions = Extension.create({
  name: 'paragraphOptions',
  addGlobalAttributes: () => [{
    types: blockTypes, attributes: {
      align: { default: null, parseHTML: (el) => alignments.find((value) => value === el.style.textAlign) ?? null,
        renderHTML: ({ align }) => align ? { style: `text-align: ${align}` } : {} },
      spacing: { default: null, parseHTML: (el) => spacing.find((value) => value === el.style.lineHeight) ?? null,
        renderHTML: ({ spacing: value }) => value ? { style: `line-height: ${value}` } : {} },
      indent: { default: 0, parseHTML: (el) => Math.min(8, (Number.parseInt(el.style.marginInlineStart, 10) || 0) / 24),
        renderHTML: ({ indent }) => indent ? { style: `margin-inline-start: ${Number(indent) * 24}px` } : {} },
      paragraphStyle: { default: null, parseHTML: (el) => styles.find((value) => value === el.getAttribute('data-paragraph-style')) ?? null,
        renderHTML: ({ paragraphStyle }) => paragraphStyle ? { 'data-paragraph-style': paragraphStyle } : {} },
    },
  }],
  addKeyboardShortcuts() {
    return {
      'Mod-Shift-x': () => this.editor.chain().unsetAllMarks().clearNodes().run(),
      'Mod-Alt-0': () => this.editor.commands.setParagraph(),
      'Mod-Shift-Enter': () => this.editor.commands.insertContent({ type: 'pageBreak' }),
    };
  },
});

export const Subscript = Mark.create({
  name: 'subscript', excludes: 'superscript',
  parseHTML: () => [{ tag: 'sub' }], renderHTML: () => ['sub', 0],
  addKeyboardShortcuts() { return { 'Mod-,': () => this.editor.commands.toggleMark(this.name) }; },
});
export const Superscript = Mark.create({
  name: 'superscript', excludes: 'subscript',
  parseHTML: () => [{ tag: 'sup' }], renderHTML: () => ['sup', 0],
  addKeyboardShortcuts() { return { 'Mod-.': () => this.editor.commands.toggleMark(this.name) }; },
});
export const Highlight = Mark.create({
  name: 'highlight',
  addAttributes: () => ({ color: { default: '#fff09c', parseHTML: (el) => el.style.backgroundColor || '#fff09c',
    renderHTML: ({ color }) => ({ style: `background-color: ${color}` }) } }),
  parseHTML: () => [{ tag: 'mark' }], renderHTML: ({ HTMLAttributes }) => ['mark', HTMLAttributes, 0],
  addKeyboardShortcuts() { return { 'Mod-Shift-h': () => this.editor.commands.toggleMark(this.name) }; },
});

export const PageBreak = Node.create({
  name: 'pageBreak', group: 'block', atom: true,
  parseHTML: () => [{ tag: 'div[data-page-break]' }],
  renderHTML: () => ['div', { 'data-page-break': 'true', 'aria-label': 'Page break', contenteditable: 'false' }],
});

export const Columns = Node.create({
  name: 'columns', group: 'block', content: 'block+', defining: true,
  addAttributes: () => ({ count: { default: 2, parseHTML: (element) => element.getAttribute('data-columns') === '3' ? 3 : 2,
    renderHTML: ({ count }) => ({ 'data-columns': count }) } }),
  parseHTML: () => [{ tag: 'section[data-columns]' }],
  renderHTML: ({ HTMLAttributes }) => ['section', HTMLAttributes, 0],
});

export const PageRegion = Node.create({
  name: 'pageRegion', group: 'block', content: 'inline*', defining: true,
  addAttributes: () => ({ region: { default: 'header', parseHTML: (el) => el.getAttribute('data-page-region') === 'footer' ? 'footer' : 'header',
    renderHTML: ({ region }) => ({ 'data-page-region': region }) } }),
  parseHTML: () => [{ tag: 'div[data-page-region]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', HTMLAttributes, 0],
});

export const pageSizes = ['letter', 'a4', 'legal'] as const;
export const pageMargins = ['normal', 'narrow', 'wide'] as const;
export type PageSetup = { size: typeof pageSizes[number]; margin: typeof pageMargins[number]; orientation: 'portrait' | 'landscape' };
export const defaultPage: PageSetup = { size: 'letter', margin: 'normal', orientation: 'portrait' };

export const PageProperties = Node.create({
  name: 'pageProperties', group: 'block', atom: true, selectable: false,
  addAttributes: () => ({
    size: { default: 'letter', parseHTML: (el) => pageSizes.find((value) => value === el.getAttribute('data-page-size')) ?? 'letter',
      renderHTML: ({ size }) => ({ 'data-page-size': size }) },
    margin: { default: 'normal', parseHTML: (el) => pageMargins.find((value) => value === el.getAttribute('data-page-margin')) ?? 'normal',
      renderHTML: ({ margin }) => ({ 'data-page-margin': margin }) },
    orientation: { default: 'portrait', parseHTML: (el) => el.getAttribute('data-orientation') === 'landscape' ? 'landscape' : 'portrait',
      renderHTML: ({ orientation }) => ({ 'data-orientation': orientation }) },
  }),
  parseHTML: () => [{ tag: 'div[data-page-size]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { hidden: true })],
});

export const Footnote = Node.create({
  name: 'footnote', inline: true, group: 'inline', atom: true,
  addAttributes: () => ({ text: { default: '', parseHTML: (el) => el.getAttribute('data-footnote'),
    renderHTML: ({ text }) => ({ 'data-footnote': text, title: text }) } }),
  parseHTML: () => [{ tag: 'sup[data-footnote]' }],
  renderHTML: ({ HTMLAttributes }) => ['sup', HTMLAttributes, '†'],
});

export const Contents = Node.create({
  name: 'tableOfContents', group: 'block', content: 'block+', defining: true,
  parseHTML: () => [{ tag: 'nav[data-document-contents]' }],
  renderHTML: () => ['nav', { 'data-document-contents': 'true', 'aria-label': 'Table of contents' }, 0],
});

export const Comment = Mark.create({
  name: 'documentComment', inclusive: false,
  addAttributes: () => ({
    text: { default: '', parseHTML: (el) => el.getAttribute('data-document-comment'),
      renderHTML: ({ text }) => ({ 'data-document-comment': text, title: text }) },
  }),
  parseHTML: () => [{ tag: 'span[data-document-comment]' }],
  renderHTML: ({ HTMLAttributes }) => ['span', HTMLAttributes, 0],
});
