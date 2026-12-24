import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { DefaultGlyph } from './editor/default-glyph.js';
import { WordProcessor, type WordProcessorHandle } from './editor/document.js';
import type { EditorImageSource } from './editor/images.js';
import type { EditorIcon } from './editor/toolbar.js';
import type { EditorTranslate } from './editor/presentation-types.js';
import type { DocSelection } from './types.js';

export { WordProcessor };
export type { WordProcessorHandle, EditorImageSource, EditorIcon };

type MountEditor = {
  root: HTMLElement;
  html: string;
  label: string;
  readOnly?: boolean;
  translate?: EditorTranslate;
  Glyph?: EditorIcon;
  imageSource?: EditorImageSource;
  /** The largest image a person can add from a file or a link. The default is 10 MB. */
  maxImageBytes?: number;
  onChange: (html: string) => void;
  onSelection: (selection: DocSelection | null) => void;
};

export function mountEditor({ root, html, label, readOnly: initialReadOnly, translate, Glyph = DefaultGlyph, imageSource, maxImageBytes, onChange, onSelection }: MountEditor) {
  const view = createRoot(root);
  let handle: WordProcessorHandle | null = null;
  const ref = (value: WordProcessorHandle | null) => { handle = value; };
  let currentContent = html;
  const render = (content: string, readOnly = false) => {
    currentContent = content;
    flushSync(() => view.render(<WordProcessor html={content} label={label} readOnly={readOnly}
      {...translate && { translate }} Glyph={Glyph} handle={ref} imageSource={imageSource} maxImageBytes={maxImageBytes} onChange={onChange} onSelection={onSelection} />));
  };
  render(html, initialReadOnly);
  return {
    render,
    setReadOnly: (readOnly: boolean) => render(handle?.read().html ?? currentContent, readOnly),
    read: () => handle?.read(),
    update: (revision: number, content: string) => handle?.update(revision, content) ?? false,
    destroy: () => view.unmount(),
  };
}
