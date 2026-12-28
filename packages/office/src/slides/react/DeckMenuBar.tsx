import { useLayoutEffect, useState } from 'react';
import { MenuRow, type ChromeMenuSpec } from '../../core/chrome/rows.js';
import type { ChromeItem } from '../../core/chrome/menu.js';
import { isHtmlDeck, slidesHash, type SlideDeck } from '../../slides.js';
import { DeckHistoryDialog } from './DeckHistoryDialog.js';
import { DeckPrintDialog } from './DeckPrintDialog.js';
import { DeckFindDialog } from './DeckFindDialog.js';
import { DeckUtilityDialog, type DeckUtilityTool } from './DeckUtilityDialog.js';
import { DeckViewDialog, type DeckViewTool } from './DeckViewDialog.js';
import { deckActions, type DeckActionId } from './deck-actions.js';
import { useDeckEditor, useDeckInternals } from './useDeckEditor.js';
import type { ReactNode } from 'react';

type Props = {
  /** The export and delete entries the File menu may offer: what the host's arrangement offers. */
  offered: ReadonlySet<DeckActionId>;
  /** The host's own small icon buttons, after the details button. */
  children?: ReactNode;
  useDeckEditorHook?: typeof useDeckEditor; useDeckInternalsHook?: typeof useDeckInternals;
};

/** Shows or hides the slide details. Drawn only when the editor has a details panel. */
function DetailsButton({ useDeckInternalsHook = useDeckInternals }: { useDeckInternalsHook?: typeof useDeckInternals }) {
  const { ui, t, details } = useDeckInternalsHook();
  const { IconButton } = ui;
  const { registerToggle } = details;
  useLayoutEffect(() => registerToggle(), [registerToggle]);
  if (!details.hasPanel) return null;
  return <IconButton className="jini-office-chrome-icon" label={t('Slide details')} icon="file-text-line"
    aria-pressed={details.shown} disabled={details.locked} onClick={details.toggle} />;
}

type Internals = ReturnType<typeof useDeckInternals>;

/** Present and rename, then the offered exports, then delete when the host allows it. */
function fileItems(offered: ReadonlySet<DeckActionId>, deletable: boolean, action: (id: DeckActionId) => ChromeItem,
  extras: ChromeItem[]): ChromeItem[] {
  const exports = (['exportPptx', 'exportPdf', 'exportPng'] as const).filter((id) => offered.has(id));
  const removal = deletable && offered.has('deleteDeck') ? [action('deleteDeck')] : [];
  return [
    action('present'), action('rename'), ...extras,
    ...(exports.length ? [{ separator: true as const, key: 'export-start' }, ...exports.map(action)] : []),
    ...(removal.length ? [{ separator: true as const, key: 'delete-start' }, ...removal] : []),
  ];
}

/** The extra Edit entries of a designed (HTML) deck. */
function designItems({ ui, t, openTool, locked }: Pick<Internals, 'ui' | 't' | 'openTool'> & { locked: boolean }): ChromeItem[] {
  const { Glyph } = ui;
  return [
    { separator: true, key: 'design-start' },
    { key: 'style', label: t('Style guide'), icon: <Glyph name="palette-line" size={16} />, disabled: locked, run: () => openTool('style') },
    { key: 'markup', label: t('Mark up slide'), icon: <Glyph name="mark-pen-line" size={16} />, disabled: locked || !ui.AnnotationCanvas, run: () => openTool('markup') },
  ];
}

function saveStatus(pending: boolean, drafted: boolean) {
  if (pending) return 'Working…';
  return drafted ? 'Unsaved changes' : 'Saved';
}

function slideItems({ deck, slide, canRun, moveSlideTo }: ReturnType<typeof useDeckEditor>,
  t: Internals['t'], action: (id: DeckActionId) => ChromeItem): ChromeItem[] {
  return [
    action('moveUp'), action('moveDown'),
    { key: 'move-start', label: t('Move to start'), disabled: !canRun('moveUp'), run: () => void moveSlideTo(slide.id, 1) },
    { key: 'move-end', label: t('Move to end'), disabled: !canRun('moveDown'), run: () => void moveSlideTo(slide.id, deck.slides.length) },
    { separator: true, key: 'remove-start' }, action('removeSlide'),
  ];
}

type MenuTool = DeckViewTool | DeckUtilityTool | 'find' | 'history' | 'print';

function copyTitle(title: string) {
  const limited = title.slice(0, 120);
  // The title limit counts UTF-16 code units. Drop a surrogate if the limit split a glyph.
  const last = limited.charCodeAt(limited.length - 1);
  return (last >= 0xd800 && last <= 0xdbff ? limited.slice(0, -1) : limited).trimEnd();
}

async function copyDeck({ ui, bridge, t }: Internals, deck: SlideDeck) {
  const { title, theme, style, slides } = deck;
  const copy = await bridge.decks.request({
    type: 'create', title: copyTitle(t('Copy of {title}', { title })),
    theme, style, slides: slides.map(({ content }) => content),
  });
  const ref = copy.slug ?? copy.id;
  // A hosted editor owns navigation; standalone editors can follow the same route as the deck list.
  if (ui.openDeck) ui.openDeck(ref, copy.title);
  else location.hash = slidesHash(ref);
}

function fileExtras(internals: Internals, editor: ReturnType<typeof useDeckEditor>, open: (tool: MenuTool) => void): ChromeItem[] {
  const { t, run } = internals;
  const { deck, draft, pending } = editor;
  const locked = pending || Boolean(draft);
  return [
    { key: 'copy', label: t('Make a copy'), disabled: locked, run: () => void run(() => copyDeck(internals, deck)) },
    { key: 'history', label: t('Version history'), run: () => open('history') },
    { key: 'print', label: t('Print'), disabled: locked, run: () => open('print') },
  ];
}

type MenuDialogProps = Internals & {
  editor: ReturnType<typeof useDeckEditor>;
  tool: MenuTool;
  close(): void;
};

function MenuDialog({ tool, ...props }: MenuDialogProps) {
  if (tool === 'history') return <DeckHistoryDialog {...props} />;
  if (tool === 'print') return <DeckPrintDialog {...props} deck={props.editor.deck} />;
  if (tool === 'find') return <DeckFindDialog {...props} />;
  if (tool === 'zoom' || tool === 'grid') return <DeckViewDialog {...props} tool={tool} />;
  return <DeckUtilityDialog {...props} tool={tool} />;
}

/** File, Edit and Insert, the save state and the details button. Menus offer only the editor's own actions. */
export function DeckMenuBar({ offered, children, useDeckEditorHook = useDeckEditor, useDeckInternalsHook = useDeckInternals }: Props) {
  const editor = useDeckEditorHook();
  const { deck, draft, pending, fullscreen, canRun, actions } = editor;
  const internals = useDeckInternalsHook();
  const { ui, t, openTool, deleteDeck, view } = internals;
  const [tool, setTool] = useState<MenuTool>();
  const close = () => setTool(undefined);
  const { Glyph } = ui;
  const action = (id: DeckActionId): ChromeItem => ({
    key: id, label: t(deckActions[id].label), icon: <Glyph name={deckActions[id].icon} size={16} />,
    disabled: !canRun(id), run: () => void actions[id](),
  });
  const locked = pending || Boolean(draft);
  const file = fileItems(offered, Boolean(deleteDeck), action, fileExtras(internals, editor, setTool));
  const edit: ChromeItem[] = [
    action('undo'),
    { key: 'find', label: t('Find and replace'), disabled: locked, run: () => setTool('find') },
    ...(isHtmlDeck(deck) ? designItems({ ui, t, openTool, locked }) : []),
  ];
  const insert: ChromeItem[] = [
    action('addSlide'), action('duplicateSlide'), { separator: true, key: 'characters-start' },
    { key: 'emoji', label: t('Emoji'), disabled: pending, run: () => setTool('emoji') },
    { key: 'symbols', label: t('Special characters'), disabled: pending, run: () => setTool('symbols') },
  ];
  const menus: ChromeMenuSpec[] = [
    { key: 'file', label: t('File'), items: file },
    { key: 'edit', label: t('Edit'), items: edit },
    { key: 'view', label: t('View'), items: [
      { key: 'filmstrip', label: t('Show filmstrip'), checked: view.filmstrip, run: () => view.setFilmstrip(!view.filmstrip) },
      { key: 'zoom', label: t('Zoom'), run: () => setTool('zoom') },
      { key: 'grid', label: t('Grid view'), run: () => setTool('grid') },
    ] },
    { key: 'insert', label: t('Insert'), items: insert },
    { key: 'slide', label: t('Slide'), items: slideItems(editor, t, action) },
    { key: 'tools', label: t('Tools'), items: [{ key: 'word-count', label: t('Word count'), run: () => setTool('word-count') }] },
    { key: 'help', label: t('Help'), items: [{ key: 'shortcuts', label: t('Keyboard shortcuts'), run: () => setTool('shortcuts') }] },
  ];
  const status = t(saveStatus(pending, Boolean(draft)));
  // Full screen keeps the same rows, so no menu is lost there.
  return <div className="jini-office-slide-menus" data-fullscreen={fullscreen ? 'true' : undefined}>
    <MenuRow label={t('Slide menus')} menus={menus} status={status} backLabel={t('Back')}>
      <DetailsButton />
      {children}
    </MenuRow>
    {tool && <MenuDialog {...internals} editor={editor} tool={tool} close={close} />}
  </div>;
}
