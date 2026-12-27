import { useContext, useState, type FormEvent } from 'react';
import type { Editor } from '@tiptap/react';
import type { JSONContent } from '@tiptap/core';
import { allowedAudio, allowedEmbed } from '../embeds.js';
import { EditorCopy } from './copy.js';

function submit(run: () => void) {
  return (event: FormEvent) => { event.preventDefault(); run(); };
}

/** A new block is followed by a line to type on. Left selected, the next insert would replace it. */
export function insertBlock(editor: Editor, content: JSONContent) {
  return editor.chain().focus().insertContent([content, { type: 'paragraph' }]).run();
}

export function MathForm({ editor, done }: { editor: Editor; done: () => void }) {
  const t = useContext(EditorCopy);
  const [latex, setLatex] = useState('');
  const [block, setBlock] = useState(false);
  return <form className="jini-office-docs-simple-fields" onSubmit={submit(() => {
    if (!latex.trim()) return;
    if (block) insertBlock(editor, { type: 'blockMath', attrs: { latex: latex.trim() } });
    else editor.chain().focus().insertContent({ type: 'inlineMath', attrs: { latex: latex.trim() } }).run();
    done();
  })}>
    <label>{t('LaTeX')} <input value={latex} onChange={(event) => setLatex(event.target.value)} /></label>
    <label><input type="checkbox" checked={block} onChange={(event) => setBlock(event.target.checked)} /> {t('On its own line')}</label>
    <button type="submit">{t('Insert equation')}</button>
  </form>;
}

export function insertMedia(editor: Editor, address: string, twitchParent?: string) {
  const embed = allowedEmbed(address.trim(), twitchParent);
  if (embed) return insertBlock(editor, { type: embed.kind, attrs: { src: embed.src } });
  const audio = /\.(?:mp3|m4a|ogg|oga|wav|flac|aac)(?:$|\?)/iu.test(address) && allowedAudio(address.trim());
  return audio ? insertBlock(editor, { type: 'audio', attrs: { src: audio } }) : false;
}

export function MediaForm({ editor, done, twitchParent }: { editor: Editor; done: () => void; twitchParent?: string | undefined }) {
  const t = useContext(EditorCopy);
  const [address, setAddress] = useState('');
  const [refused, refuse] = useState(false);
  return <form className="jini-office-docs-simple-fields" onSubmit={submit(() => {
    if (insertMedia(editor, address, twitchParent)) done();
    else refuse(true);
  })}>
    <label>{t('Video or audio address')} <input type="url" value={address} onChange={(event) => setAddress(event.target.value)} /></label>
    <button type="submit">{t('Insert')}</button>
    {refused && <small role="alert">{t('Use a YouTube or Twitch address, or the HTTPS address of an audio file.')}</small>}
  </form>;
}

export function FootnoteForm({ editor, done }: { editor: Editor; done: () => void }) {
  const t = useContext(EditorCopy);
  const [note, setNote] = useState('');
  return <form className="jini-office-docs-simple-fields" onSubmit={submit(() => {
    if (!note.trim()) return;
    editor.chain().focus().insertContent({ type: 'footnote', attrs: { text: note.trim() } }).run();
    done();
  })}>
    <label>{t('Footnote')} <input maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} /></label>
    <button type="submit">{t('Insert footnote')}</button>
  </form>;
}

export function CommentForm({ editor, done }: { editor: Editor; done: () => void }) {
  const t = useContext(EditorCopy);
  const [comment, setComment] = useState('');
  return <form className="jini-office-docs-simple-fields" onSubmit={submit(() => {
    if (editor.state.selection.empty || !comment.trim()) return;
    editor.chain().focus().setMark('documentComment', { text: comment.trim() }).run();
    done();
  })}>
    <label>{t('Comment on selection')} <input maxLength={500} value={comment} onChange={(event) => setComment(event.target.value)} /></label>
    <button type="submit" disabled={editor.state.selection.empty || !comment.trim()}>{t('Add comment')}</button>
  </form>;
}
