import { useRef } from 'react';
import { useMenuKeyboard, useDismissOnOutsideOrEscape } from '../../../../browser/index.js';
import { useT } from '../../../i18n/index.js';

export interface ZoomMenuProps {
  useMenuKeyboardHook?: typeof useMenuKeyboard;
  zoom: number;
  levels: readonly number[];
  isOpen: boolean;
  onToggle(): void;
  onClose(): void;
  onSelect(level: number): void;
  useTHook?: typeof useT;
  useDismissOnOutsideOrEscapeHook?: typeof useDismissOnOutsideOrEscape;
}

/** Percentage zoom trigger + preset dropdown, matching the source's zoom-menu shape. Outside-click/Escape dismiss is local to this component (small, self-contained UI behavior — see `features/version-manager/`'s `VersionPromptPopover` for the same pattern). */
export function ZoomMenu({ useMenuKeyboardHook = useMenuKeyboard, zoom, levels, isOpen, onToggle, onClose, onSelect, useTHook = useT, useDismissOnOutsideOrEscapeHook = useDismissOnOutsideOrEscape }: ZoomMenuProps) {
  const t = useTHook();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const keys = useMenuKeyboardHook({ open: isOpen, onOpen: onToggle, onClose });

  useDismissOnOutsideOrEscapeHook({ onDismiss: onClose }, { enabled: isOpen, containerRef: wrapRef });

  return (
    <div className="jini-zoom-menu" ref={wrapRef}>
      <button
        ref={keys.triggerRef}
        onKeyDown={keys.onTriggerKeyDown}
        type="button"
        className="jini-zoom-trigger"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        title={t('Reset zoom')}
        onClick={onToggle}
      >
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>{zoom}%</span>
      </button>
      {isOpen ? (
        <div className="jini-zoom-menu-popover" role="menu" ref={keys.menuRef} onKeyDown={keys.onMenuKeyDown}>
          {levels.map((level) => (
            <button
              key={level}
              type="button"
              className={`jini-zoom-menu-item${zoom === level ? ' active' : ''}`}
              role="menuitem" tabIndex={-1}
              onClick={() => onSelect(level)}
            >
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{level}%</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
