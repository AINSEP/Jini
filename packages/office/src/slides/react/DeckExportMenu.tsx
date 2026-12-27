import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { menuShift, visibleBox, watchVisibleBox } from '../../core/menu-fit.js';
import { deckActions, knownActions, type DeckActionId } from './deck-actions.js';
import { useDeckEditor, useDeckInternals } from './useDeckEditor.js';

const exportActions: readonly DeckActionId[] = ['exportPptx', 'exportPdf', 'exportPng'];
const entries = '[role="menuitem"]';

function nextEntry(key: string, current: number, count: number) {
  if (key === 'ArrowDown') return (current + 1) % count;
  if (key === 'ArrowUp') return current <= 0 ? count - 1 : current - 1;
  if (key === 'Home') return 0;
  return key === 'End' ? count - 1 : undefined;
}

/** Open state, outside-press and Escape dismissal, arrow keys and focus return for one menu button. */
function useActionMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // Found in the DOM rather than by ref: a host's IconButton need not forward one.
  const close = (restoreFocus: boolean) => {
    if (restoreFocus) root.current?.querySelector<HTMLElement>('button')?.focus();
    setOpen(false);
  };
  // A wrapped toolbar can put the button at the start of a line, where a list that ends at it is cut off.
  useLayoutEffect(() => {
    const list = root.current?.querySelector<HTMLElement>('[role="menu"]');
    const editor = root.current?.closest('.jini-office-slides-editor');
    if (!list || !editor) return;
    const align = () => {
      // A panel resize can move the trigger to another line while the menu is open.
      list.removeAttribute('data-align-start');
      list.style.translate = '';
      // The list must be inside the editor and inside whatever cuts the editor off.
      const seen = visibleBox(list);
      const bounds = editor.getBoundingClientRect();
      const min = Math.max(seen.min, bounds.left);
      const max = Math.min(seen.max, bounds.right);
      const { left, right } = list.getBoundingClientRect();
      list.toggleAttribute('data-align-start', left < min || right > max);
      // Neither side of the button may have room.
      const placed = list.getBoundingClientRect();
      const shift = menuShift({ left: placed.left, right: placed.right, min, max, gap: 0 });
      if (shift) list.style.translate = `${shift}px`;
    };
    align();
    return watchVisibleBox(list, align, [editor]);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>(entries)?.focus();
    const pressed = (event: Event) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', pressed, true);
    return () => document.removeEventListener('pointerdown', pressed, true);
  }, [open]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (event.key === 'Tab') { setOpen(false); return; }
    const items = [...(root.current?.querySelectorAll<HTMLElement>(entries) ?? [])];
    const next = nextEntry(event.key, items.indexOf(document.activeElement as HTMLElement), items.length);
    if (next === undefined && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (next === undefined) close(true);
    else items[next]?.focus();
  };
  return { open, root, onKeyDown, close, toggle: () => setOpen((value) => !value) };
}

/** A three-dots button with text entries, by default the deck's export formats. */
export function DeckExportMenu({ items = exportActions, useDeckEditorHook = useDeckEditor, useDeckInternalsHook = useDeckInternals, useActionMenuHook = useActionMenu }: {
  items?: readonly DeckActionId[] | undefined;
  useDeckEditorHook?: typeof useDeckEditor; useDeckInternalsHook?: typeof useDeckInternals; useActionMenuHook?: typeof useActionMenu;
}) {
  const { fullscreen, canRun, actions } = useDeckEditorHook();
  const { ui, t, deleteDeck } = useDeckInternalsHook();
  const { IconButton, Glyph } = ui;
  const menu = useActionMenuHook();
  const shown = knownActions(items).filter((id) => id !== 'deleteDeck' || deleteDeck);
  if (!shown.length) return null;
  const label = t(shown.every((id) => deckActions[id].format) ? 'Export' : 'More actions');
  const enabled = shown.some(canRun);
  return <div className="jini-office-slide-menu" ref={menu.root} onKeyDown={menu.onKeyDown}>
    {/* aria-disabled keeps the trigger focusable, so focus can return to it while an export runs. */}
    <IconButton className="jini-office-chrome-icon" label={label} icon="more-2-line" aria-haspopup="menu" aria-expanded={menu.open} aria-disabled={!enabled || undefined}
      onClick={() => { if (enabled || menu.open) menu.toggle(); }} />
    {menu.open && <div role="menu" aria-label={label} className="jini-office-slide-menu-list">
      {shown.map((id, position) => <Fragment key={id}>
        {id === 'deleteDeck' && position > 0 && <hr />}
        <button type="button" role="menuitem" tabIndex={-1} className="jini-office-slide-menu-item"
          aria-disabled={!canRun(id) || undefined} onClick={() => { menu.close(true); void actions[id](); }}>
          <span className="jini-office-slide-menu-icon" aria-hidden="true"><Glyph name={deckActions[id].icon} size={16} /></span>
          {t(id === 'fullscreen' && fullscreen ? 'Exit full screen' : deckActions[id].menuLabel ?? deckActions[id].label)}
        </button>
      </Fragment>)}
    </div>}
  </div>;
}
