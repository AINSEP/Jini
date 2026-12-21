import { useId, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { useEditorState, type Editor } from '@tiptap/react';
import { imageReference, type EditorImage } from './images.js';
import type { EditorTranslate } from './presentation-types.js';

export type { EditorTranslate } from './presentation-types.js';
export type EditorIcon = (props: { name: string }) => ReactNode;

export const english: EditorTranslate = (key, vars) => key.replace(/\{(\w+)\}/gu, (token, name: string) => String(vars?.[name] ?? token));

type Presentation = { t: EditorTranslate; Icon?: EditorIcon | undefined };

const formats = [
  { name: 'Bold', mark: 'bold', icon: 'bold' },
  { name: 'Italic', mark: 'italic', icon: 'italic' },
  { name: 'Strikethrough', mark: 'strike', icon: 'strikethrough' },
  { name: 'Inline code', mark: 'code', icon: 'code-s-slash-line' },
] as const;
const blocks = [
  { name: 'Bullet list', node: 'bulletList', icon: 'list-unordered' },
  { name: 'Numbered list', node: 'orderedList', icon: 'list-ordered' },
  { name: 'Checklist', node: 'taskList', icon: 'list-check-2' },
  { name: 'Quote', node: 'blockquote', icon: 'double-quotes-l' },
  { name: 'Code block', node: 'codeBlock', icon: 'code-box-line' },
] as const;

export function safeLink({ href }: { href: string }) {
  try { return ['https:', 'http:', 'mailto:'].includes(new URL(href).protocol); }
  catch { return false; }
}

export function FormatButton({ label, glyph, Icon, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string; glyph: string; Icon?: EditorIcon | undefined;
}) {
  return <button {...props} type="button" className={Icon ? 'jini-office-docs-editor-icon' : undefined} aria-label={label} title={label}>
    {Icon ? <span aria-hidden="true"><Icon name={glyph} /></span> : label}
  </button>;
}

function LinkControl({ editor, t, Icon }: { editor: Editor } & Presentation) {
  const inputId = useId();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [href, setHref] = useState('');
  const [error, setError] = useState(false);
  const toggle = () => {
    setHref(String(editor.getAttributes('link')['href'] ?? ''));
    setError(false);
    setOpen(!open);
  };
  const apply = () => {
    const value = href.trim();
    if (value && !safeLink({ href: value })) return setError(true);
    const chain = editor.chain().focus().extendMarkRange('link');
    if (value) chain.setLink({ href: value }).run();
    else chain.unsetLink().run();
    setOpen(false);
  };
  return <div className="jini-office-docs-editor-link-control">
    <FormatButton label={t('Edit link')} glyph="link" Icon={Icon} aria-expanded={open} aria-controls={panelId} onClick={toggle} />
    <div className="jini-office-docs-editor-link" id={panelId} hidden={!open}>
      <label htmlFor={inputId}>{t('Link URL')}</label>
      <input id={inputId} value={href} aria-invalid={error || undefined} onChange={(event) => setHref(event.target.value)} />
      <button type="button" onClick={apply}>{t(href.trim() ? 'Apply link' : 'Remove link')}</button>
      {error && <span role="alert">{t('Enter an HTTPS, HTTP, or mailto URL.')}</span>}
    </div>
  </div>;
}

function ImageControl({ editor, images, t }: { editor: Editor; images: readonly EditorImage[]; t: EditorTranslate }) {
  if (!images.length) return null;
  const label = t('Insert Library image');
  return <select value="" aria-label={label} onChange={(event) => {
    const image = images.find(({ id }) => id === event.target.value);
    if (image) editor.chain().focus().setImage({ src: imageReference(image), alt: image.label }).run();
  }}>
    <option value="">{label}</option>
    {images.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
  </select>;
}

function TableControls({ editor, active, t, Icon }: { editor: Editor; active: boolean } & Presentation) {
  return active ? <>
    <FormatButton label={t('Add row')} glyph="insert-row-bottom" Icon={Icon} onClick={() => editor.chain().focus().addRowAfter().run()} />
    <FormatButton label={t('Add column')} glyph="insert-column-right" Icon={Icon} onClick={() => editor.chain().focus().addColumnAfter().run()} />
    <FormatButton label={t('Delete table')} glyph="delete-bin-line" Icon={Icon} onClick={() => editor.chain().focus().deleteTable().run()} />
  </> : <FormatButton label={t('Insert table')} glyph="table-line" Icon={Icon}
    onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} />;
}

export function FormattingToolbar({ editor, images, t, Icon, useEditorStateHook = useEditorState }: { editor: Editor; images: readonly EditorImage[]; useEditorStateHook?: typeof useEditorState } & Presentation) {
  const state = useEditorStateHook({ editor, selector: ({ editor: current }) => ({
    heading: Number(current.getAttributes('heading')['level'] ?? 0),
    marks: formats.map(({ mark }) => current.isActive(mark)),
    nodes: blocks.map(({ node }) => current.isActive(node)),
    table: current.isActive('table'),
    undo: current.can().undo(),
    redo: current.can().redo(),
  }) });
  return <>
    <div className="jini-office-docs-editor-group">
      <select aria-label={t('Heading style')} value={state.heading} onChange={(event) => {
        const level = Number(event.target.value) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
        const chain = editor.chain().focus();
        if (level) chain.setHeading({ level }).run();
        else chain.setParagraph().run();
      }}>
        <option value={0}>{t('Paragraph')}</option>
        {[1, 2, 3, 4, 5, 6].map((level) => <option key={level} value={level}>{t('Heading {level}', { level })}</option>)}
      </select>
    </div>
    <div className="jini-office-docs-editor-group" role="group" aria-label={t('Text styles')}>
      {formats.map(({ name, mark, icon }, i) => <FormatButton key={mark} label={t(name)} glyph={icon} Icon={Icon}
        aria-pressed={state.marks[i]} onClick={() => editor.chain().focus().toggleMark(mark).run()} />)}
    </div>
    <div className="jini-office-docs-editor-group" role="group" aria-label={t('Block styles')}>
      {blocks.map(({ name, node, icon }, i) => <FormatButton key={node} label={t(name)} glyph={icon} Icon={Icon}
        aria-pressed={state.nodes[i]} onClick={() => toggleBlock({ editor, node })} />)}
    </div>
    <div className="jini-office-docs-editor-group" role="group" aria-label={t('Insert')}>
      <LinkControl editor={editor} t={t} Icon={Icon} />
      <TableControls editor={editor} active={state.table} t={t} Icon={Icon} />
      <ImageControl editor={editor} images={images} t={t} />
    </div>
    <div className="jini-office-docs-editor-group" role="group" aria-label={t('History')}>
      <FormatButton label={t('Undo')} glyph="arrow-go-back-line" Icon={Icon} disabled={!state.undo} onClick={() => editor.chain().focus().undo().run()} />
      <FormatButton label={t('Redo')} glyph="arrow-go-forward-line" Icon={Icon} disabled={!state.redo} onClick={() => editor.chain().focus().redo().run()} />
    </div>
  </>;
}

function toggleBlock({ editor, node }: { editor: Editor; node: typeof blocks[number]['node'] }) {
  const chain = editor.chain().focus();
  switch (node) {
    case 'bulletList': return chain.toggleBulletList().run();
    case 'orderedList': return chain.toggleOrderedList().run();
    case 'taskList': return chain.toggleTaskList().run();
    case 'blockquote': return chain.toggleBlockquote().run();
    case 'codeBlock': return chain.toggleCodeBlock().run();
  }
}
