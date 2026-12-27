import { Extension, getHTMLFromFragment } from '@tiptap/core';
import type { Node as ProseMirrorNode, NodeType } from '@tiptap/pm/model';
import { Plugin, type Transaction } from '@tiptap/pm/state';

const caretAttribute = 'endCaret';

function isEndCaret(node: ProseMirrorNode | null) {
  return node?.attrs[caretAttribute] === true;
}

/** The extra line gives the browser a text cursor below the last block. It has no saved content. */
export function documentContent(doc: ProseMirrorNode) {
  const last = doc.lastChild;
  return last && isEndCaret(last) && !last.content.size
    ? doc.content.cut(0, doc.content.size - last.nodeSize)
    : doc.content;
}

export function documentHTML(doc: ProseMirrorNode) {
  return getHTMLFromFragment(documentContent(doc), doc.type.schema);
}

function reconcileEndCaret(tr: Transaction, paragraph: NodeType, hasStyle: (node: ProseMirrorNode) => boolean) {
  const { doc } = tr;
  doc.forEach((node, offset, index) => {
    if (!isEndCaret(node)) return;
    const pos = tr.mapping.map(offset);
    // Text or paragraph formatting makes this an authored block. The marker must stay gone if the user clears it later.
    if (node.content.size || hasStyle(node)) {
      tr.setNodeAttribute(pos, caretAttribute, false);
      return;
    }
    // A split or insert can leave the spare line before an authored block. An authored paragraph at the end also supplies a caret.
    if (index !== doc.childCount - 1 || doc.maybeChild(index - 1)?.type === paragraph || !offset) {
      tr.delete(pos, pos + node.nodeSize);
    }
  });
  // Supply the spare line only where a paragraph is needed to type below the last block.
  if (tr.doc.lastChild?.type !== paragraph) {
    tr.insert(tr.doc.content.size, paragraph.create({ [caretAttribute]: true }));
  }
  return tr.docChanged ? tr : null;
}

export const EndCaret = Extension.create({
  name: 'endCaret',
  addGlobalAttributes: () => [{
    types: ['paragraph'],
    attributes: {
      [caretAttribute]: { default: false, rendered: false, parseHTML: () => false, keepOnSplit: false },
    },
  }],
  onCreate() {
    // Make the line clickable on first render, even when no other extension dispatches on create.
    this.editor.view.dispatch(this.editor.state.tr.setMeta('preventUpdate', true).setMeta('addToHistory', false));
  },
  addProseMirrorPlugins() {
    const paragraph = this.editor.schema.nodes['paragraph']!;
    const defaults = paragraph.create().attrs;
    const style = this.editor.extensionManager.attributes
      .filter(({ type, attribute }) => type === paragraph.name && attribute.rendered)
      .map(({ name }) => name);
    return [new Plugin({
      appendTransaction: (_transactions, _oldState, { tr }) =>
        reconcileEndCaret(tr, paragraph, node => style.some(name => node.attrs[name] !== defaults[name])),
    })];
  },
});
