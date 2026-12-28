import { emoji, symbols } from '../../core/chrome/characters.js';
import { slideContent, type SlideContent } from '../../slides.js';
import { SlideModal } from './SlideModal.js';
import type { DocumentsUi, Translate } from './ports.js';
import type { DeckEditorApi } from './useDeckEditor.js';

export type DeckUtilityTool = 'emoji' | 'symbols' | 'word-count' | 'shortcuts';

const labels = {
  emoji: 'Emoji', symbols: 'Special characters', 'word-count': 'Word count', shortcuts: 'Keyboard shortcuts',
} as const;

function inserted(content: SlideContent, character: string): SlideContent {
  // The picker values are fixed Unicode text. HTML layouts display their body instead of the slide title.
  if (content.layout === 'html') return { ...content, html: `${content.html}<p>${character}</p>` };
  return { ...content, title: content.title + character };
}

function CharacterChoices({ editor, tool, t, close }: {
  editor: DeckEditorApi; tool: 'emoji' | 'symbols'; t: Translate; close(): void;
}) {
  const { content, editSlide, pending } = editor;
  const characters = tool === 'emoji' ? emoji : symbols;
  return <>
    <p>{t(content.layout === 'html' ? 'Insert into slide body' : 'Insert into slide title')}</p>
    <div className="jini-office-slide-character-grid">
      {characters.map((character) => {
        const next = inserted(content, character);
        return <button key={character} type="button" className="jini-office-button is-tonal"
          disabled={pending || !slideContent.safeParse(next).success}
          onClick={() => { editSlide(next); close(); }}>{character}</button>;
      })}
    </div>
  </>;
}

function NotesCount({ ui, editor }: { ui: DocumentsUi; editor: DeckEditorApi }) {
  const { useFormats } = ui;
  const { t, locale, number } = useFormats();
  const segmenter = new Intl.Segmenter(locale, { granularity: 'word' });
  const words = (notes: string) => [...segmenter.segment(notes)].filter(({ isWordLike }) => isWordLike).length;
  const { deck, slide, content } = editor;
  const current = words(content.notes);
  // Count the in-progress notes once in the same total as the other slides' saved notes.
  const others = deck.slides.filter(({ id }) => id !== slide.id);
  const total = others.reduce((sum, { content }) => sum + words(content.notes), current);
  return <dl>
    <dt>{t('Words in speaker notes on this slide')}</dt><dd>{number(current)}</dd>
    <dt>{t('Words in speaker notes across the deck')}</dt><dd>{number(total)}</dd>
  </dl>;
}

const shortcuts = [
  ['Open a focused menu', 'Down Arrow'],
  ['Move between menu items', 'Up Arrow / Down Arrow'],
  ['Activate the focused control', 'Enter'],
  ['Close a menu or dialog', 'Escape'],
  ['Next slide in presentation', 'Right Arrow / Page Down'],
  ['Previous slide in presentation', 'Left Arrow / Page Up'],
  ['First slide in presentation', 'Home'],
  ['Last slide in presentation', 'End'],
] as const;

function ShortcutList({ t }: { t: Translate }) {
  return <dl className="jini-office-slide-shortcuts">
    {shortcuts.map(([action, keys]) => <div key={action}><dt>{t(action)}</dt><dd><kbd>{t(keys)}</kbd></dd></div>)}
  </dl>;
}

export function DeckUtilityDialog({ ui, t, editor, tool, close }: {
  ui: DocumentsUi; t: Translate; editor: DeckEditorApi; tool: DeckUtilityTool; close(): void;
}) {
  const title = t(labels[tool]);
  return <SlideModal ui={ui} title={title} onClose={close}>
    <h2>{title}</h2>
    {tool === 'word-count' && <NotesCount ui={ui} editor={editor} />}
    {tool === 'shortcuts' && <ShortcutList t={t} />}
    {(tool === 'emoji' || tool === 'symbols') && <CharacterChoices editor={editor} tool={tool} t={t} close={close} />}
  </SlideModal>;
}
