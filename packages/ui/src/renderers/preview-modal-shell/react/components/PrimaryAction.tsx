import type { ReactElement } from 'react';
import { useMenuKeyboard } from '../../../../browser/useMenuKeyboard.js';
import { useT } from '../../../react/i18n.js';
import type { PreviewModalPrimaryAction } from '../../types.js';
import type { PreviewModalShellController } from '../hooks/usePreviewModalShell.js';
import type { PreviewModalViewLike } from '../../rules.js';

type ShellController = Pick<PreviewModalShellController<PreviewModalViewLike>, 'primaryMenuOpen' | 'setPrimaryMenuOpen' | 'primaryMenuRef'>;
type ShellIcons = { 'chevron-down': () => ReactElement };

function PrimaryButton({ action }: { action: PreviewModalPrimaryAction }) {
  return (
    <button
      type="button"
      onClick={action.onClick}
      disabled={action.disabled || action.busy}
      aria-busy={action.busy ? 'true' : undefined}
      {...(action.testId ? { 'data-testid': action.testId } : {})}
      data-preview-modal-primary-action=""
    >
      {action.busy ? action.busyLabel ?? action.label : action.label}
    </button>
  );
}

export function PrimaryAction({
  useMenuKeyboardHook = useMenuKeyboard,
  action,
  controller,
  icons,
  useTHook = useT,
}: {
  action: PreviewModalPrimaryAction;
  useMenuKeyboardHook?: typeof useMenuKeyboard;
  controller: ShellController;
  icons: ShellIcons;
  useTHook?: typeof useT;
}) {
  const t = useTHook();
  const menu = action.menu ?? [];
  const keys = useMenuKeyboardHook({
    open: controller.primaryMenuOpen,
    onOpen: () => controller.setPrimaryMenuOpen(true),
    onClose: () => controller.setPrimaryMenuOpen(false),
  });

  if (menu.length === 0) return <PrimaryButton action={action} />;

  return (
    <div ref={controller.primaryMenuRef} style={{ position: 'relative', display: 'flex' }} data-preview-modal-primary-action-group="">
      <PrimaryButton action={action} />
      <button
        type="button"
        onClick={() => controller.setPrimaryMenuOpen((v) => !v)}
        disabled={action.disabled || action.busy}
        ref={keys.triggerRef}
        onKeyDown={keys.onTriggerKeyDown}
        aria-haspopup="menu"
        aria-expanded={controller.primaryMenuOpen}
        aria-label={t('More ways to {label}', { label: action.label })}
        {...(action.testId ? { 'data-testid': `${action.testId}-menu` } : {})}
        data-preview-modal-primary-action-caret=""
      >
        {icons['chevron-down']()}
      </button>
      {controller.primaryMenuOpen ? <PrimaryActionMenu keys={keys} menu={menu} controller={controller} /> : null}
    </div>
  );
}

function PrimaryActionMenu({
  keys,
  menu,
  controller,
}: {
  keys: ReturnType<typeof useMenuKeyboard<HTMLDivElement>>;
  menu: NonNullable<PreviewModalPrimaryAction['menu']>;
  controller: ShellController;
}) {
  return (
    <div role="menu" ref={keys.menuRef} onKeyDown={keys.onMenuKeyDown} data-preview-modal-primary-action-popover="">
      {menu.map((item, index) => (
        <button
          key={item.testId ?? `${item.label}-${index}`}
          type="button"
          role="menuitem"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            controller.setPrimaryMenuOpen(false);
            item.onClick();
          }}
          {...(item.testId ? { 'data-testid': item.testId } : {})}
          data-preview-modal-primary-action-option=""
        >
          <span data-preview-modal-primary-action-option-label="">{item.label}</span>
          {item.description ? (
            <span data-preview-modal-primary-action-option-desc="">{item.description}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}
