import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { DefaultGlyph } from './editor/default-glyph.js';
import { WordProcessor, type WordProcessorHandle } from './editor/document.js';
import type { EditorImageSource } from './editor/images.js';
import type { EditorIcon } from './editor/toolbar.js';
import type { EditorTranslate } from './editor/presentation-types.js';
import type { DocExportFormat, DocsChrome } from './editor/menus.js';
import type { MentionNames } from './editor/addons.js';
import type { DocSelection } from './types.js';

export { WordProcessor };
export type { WordProcessorHandle, EditorImageSource, EditorIcon, DocsChrome, DocExportFormat, MentionNames };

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
  chrome?: DocsChrome;
  mentions?: MentionNames;
  twitchParent?: string;
};

export function mountEditor({ root, html, label, readOnly: initialReadOnly, translate, Glyph = DefaultGlyph, imageSource, maxImageBytes, onChange, onSelection, chrome: initialChrome, mentions, twitchParent }: MountEditor) {
  const view = createRoot(root);
  let handle: WordProcessorHandle | null = null;
  const ref = (value: WordProcessorHandle | null) => { handle = value; };
  let currentContent = html;
  let currentReadOnly = initialReadOnly ?? false;
  let chrome = initialChrome;
  const render = (content: string, readOnly = false) => {
    currentContent = content;
    currentReadOnly = readOnly;
    flushSync(() => view.render(<WordProcessor html={content} label={label} readOnly={readOnly}
      {...translate && { translate }} Glyph={Glyph} handle={ref} imageSource={imageSource} maxImageBytes={maxImageBytes} chrome={chrome} mentions={mentions} twitchParent={twitchParent} onChange={onChange} onSelection={onSelection} />));
  };
  render(html, initialReadOnly);
  return {
    render,
    setReadOnly: (readOnly: boolean) => render(handle?.read().html ?? currentContent, readOnly),
    /** Redraw the menu row with what the host can do now. */
    setChrome: (next: DocsChrome) => { chrome = next; render(handle?.read().html ?? currentContent, currentReadOnly); },
    read: () => handle?.read(),
    update: (revision: number, content: string) => handle?.update(revision, content) ?? false,
    destroy: () => view.unmount(),
  };
}
