import { useMenuKeyboard } from '../../../../browser/index.js';
import { useT } from '../../../i18n/index.js';
import { usePresentMenu } from './PresentMenu.hooks.js';

export interface PresentMenuProps {
  useMenuKeyboardHook?: typeof useMenuKeyboard;
  disabled?: boolean;
  /** Present inline in the current view (closing the menu is the only behavior this component owns for that action — the host decides what "inline" means for its own layout). */
  onPresentInline(): void;
  onPresentFullscreen(): void;
  onPresentInNewTab(): void;
  useTHook?: typeof useT;
  usePresentMenuHook?: typeof usePresentMenu;
}

/** The three present actions (source's `presentInThisTab`/`presentFullscreen`/`presentNewTab`), as a disclosure menu. Open/close is local UI state, same shape as `ZoomMenu`. */
export function PresentMenu({ useMenuKeyboardHook = useMenuKeyboard, disabled, onPresentInline, onPresentFullscreen, onPresentInNewTab, useTHook = useT, usePresentMenuHook = usePresentMenu }: PresentMenuProps) {
  const t = useTHook();
  const { open, setOpen, wrapRef, select } = usePresentMenuHook({});
  const keys = useMenuKeyboardHook({ open, onOpen: () => setOpen(true), onClose: () => setOpen(false) });

  return (
    <div className="jini-present-menu" ref={wrapRef}>
      <button
        ref={keys.triggerRef}
        onKeyDown={keys.onTriggerKeyDown}
        type="button"
        className="jini-present-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        {t('Present')}
      </button>
      {open ? (
        <div className="jini-present-menu-popover" role="menu" ref={keys.menuRef} onKeyDown={keys.onMenuKeyDown}>
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => select(onPresentInline)}>
            {t('In this tab')}
          </button>
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => select(onPresentFullscreen)}>
            {t('Fullscreen')}
          </button>
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => select(onPresentInNewTab)}>
            {t('New tab')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
