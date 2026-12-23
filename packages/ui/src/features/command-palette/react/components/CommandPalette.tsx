import { useId, type KeyboardEvent, type MouseEvent } from 'react';
import type { useT } from '../../../i18n/index.js';
import type { CommandPaletteItem } from '../../types.js';
import type { useWiredCommandPalette } from '../hooks/useCommandPalette.js';
import { CommandPaletteRow } from './CommandPaletteRow.js';
import type { useCommandPaletteView } from './CommandPalette.hooks.js';

export interface CommandPaletteProps {
  items: readonly CommandPaletteItem[];
  onSelect: (item: CommandPaletteItem) => void;
  onClose: () => void;
  scopeKey?: string | undefined;
  placeholder?: string | undefined;
  /** Accessible name of the dialog and its result list. Defaults to the translated "Command palette". */
  label?: string | undefined;
  /** Required hooks: the host injects the real implementations (type-only references here, no local defaults). */
  useWiredCommandPalette: typeof useWiredCommandPalette;
  useTHook: typeof useT;
  useCommandPaletteViewHook: typeof useCommandPaletteView;
}

/**
 * The key handler sits on the search input, so a press anywhere else in the panel must not take focus
 * from it: Escape and the arrows would stop working. Cancelling the mouse-down keeps focus and still
 * lets rows receive their click. The input is left alone so text selection in it works.
 * The press also stops here, so it never reaches the backdrop's close handler.
 */
function keepSearchFocused(event: MouseEvent) {
  event.stopPropagation();
  if ((event.target as Element).tagName !== 'INPUT') event.preventDefault();
}

/**
 * The dialog is modal and the search input is its only tab stop, so Tab and Shift+Tab have nowhere to go
 * inside it; the default would move focus to the page behind.
 */
function keepTabInside(event: KeyboardEvent) {
  if (event.key === 'Tab') event.preventDefault();
}

/**
 * A full-screen Cmd/Ctrl+P-style palette: a single search input over a
 * ranked, keyboard-navigable result list (arrow keys + wraparound, Enter to
 * select, Escape to close), with still-extant recents surfaced first for an
 * empty query. The host owns opening/closing it (there's no built-in
 * keybinding) and supplies the searchable `items`.
 *
 * Origin: `QuickSwitcher.tsx` — the origin's `ProjectFile`/`WorkspaceContextItem`
 * split (files vs. tabs, two different shapes) is replaced by one generic
 * `CommandPaletteItem`; see `070311a07^:packages/ui/source-map.md` (section "features/command-palette/") for the full
 * genericization writeup, including why this is a distinct primitive from
 * `features/mention-autocomplete/`.
 */
export function CommandPalette(required: CommandPaletteProps, _optional = {}) {
  const {
    items,
    onSelect,
    onClose,
    scopeKey,
    placeholder,
    label,
    useWiredCommandPalette: useWiredCommandPaletteHook,
    useTHook,
    useCommandPaletteViewHook,
  } = required;
  const t = useTHook();
  const palette = useWiredCommandPaletteHook({ items, onSelect, onClose, scopeKey });
  const { listRef, setInputRef } = useCommandPaletteViewHook({ cursor: palette.cursor });

  const hasQuery = palette.query.trim().length > 0;
  const emptyLabel = hasQuery ? t('No matches') : t('No items');
  const resolvedPlaceholder = placeholder ?? t('Search…');
  const resolvedLabel = label ?? t('Command palette');

  // Ids follow the item, not the row position: after a new query the cursor is back on row 0, and a
  // position-based id would not change, so a screen reader could stay silent about the new top result.
  // Encoded because an id referenced by ARIA cannot contain spaces.
  const listId = useId();
  const optionId = (itemId: string) => `${listId}-option-${encodeURIComponent(itemId)}`;
  const activeResult = palette.results[palette.cursor];

  return (
    <div
      className="jini-command-palette-overlay"
      onMouseDown={onClose}
      onKeyDown={keepTabInside}
      role="dialog"
      aria-modal="true"
      aria-label={resolvedLabel}
    >
      <div className="jini-command-palette" onMouseDown={keepSearchFocused}>
        <input
          ref={setInputRef}
          className="jini-command-palette__input"
          value={palette.query}
          onChange={(event) => palette.setQuery(event.target.value)}
          onKeyDown={palette.handleKeyDown}
          placeholder={resolvedPlaceholder}
          spellCheck={false}
          aria-label={resolvedPlaceholder}
          // Focus stays in the input; `aria-activedescendant` is what tells a screen reader which
          // option the arrow keys have reached.
          role="combobox"
          aria-expanded={palette.results.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeResult ? optionId(activeResult.item.id) : undefined}
        />
        <div className="jini-command-palette__list" id={listId} ref={listRef} role="listbox" aria-label={resolvedLabel}>
          {palette.results.map((result, index) => (
            <CommandPaletteRow
              key={result.item.id}
              id={optionId(result.item.id)}
              result={result}
              index={index}
              active={index === palette.cursor}
              onHover={palette.setCursorTo}
              onSelect={palette.selectResult}
            />
          ))}
        </div>
        {/* Outside the listbox (which may own options only), and always mounted so the message is announced. */}
        <div role="status">
          {palette.results.length === 0 ? <div className="jini-command-palette__empty">{emptyLabel}</div> : null}
        </div>
        <div className="jini-command-palette__footer">
          <span><kbd>↑</kbd><kbd>↓</kbd> {t('Navigate')}</span>
          <span><kbd>↵</kbd> {t('Select')}</span>
          <span><kbd>esc</kbd> {t('Close')}</span>
        </div>
      </div>
    </div>
  );
}
