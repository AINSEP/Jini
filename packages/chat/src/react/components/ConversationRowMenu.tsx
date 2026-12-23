import { useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from './Icon.js';

/** Keep this single-item menu within the row so the list cannot clip it at either scroll edge. */
export function ConversationRowMenu({ itemId, label, accessibleLabel, deleteLabel, onDelete }: {
  itemId: string; label: string; accessibleLabel: string; deleteLabel: string; onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const handleKey = (event: KeyboardEvent) => {
    // The outer switcher handles the same keys, so consume them only inside the row menu.
    if (open && event.key === 'Escape') close();
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') setOpen(true);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return <div className="jini-conv-item-actions" onKeyDown={handleKey}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button type="button" ref={trigger} className="jini-conv-item-more" data-testid={`conversation-actions-${itemId}`}
      aria-haspopup="menu" aria-expanded={open} aria-label={accessibleLabel} title={label} onClick={() => setOpen(!open)}>
      <Icon name="more" size={16} />
    </button>
    {open && <div role="menu" aria-label={accessibleLabel} className="jini-conv-item-menu"
      onMouseDown={event => {
        // WebKit can blur a menu button on mouse down, closing the menu before click.
        event.preventDefault();
      }}>
      <button type="button" role="menuitem" autoFocus className="jini-conv-item-delete" title={deleteLabel}
        data-testid={`conversation-delete-${itemId}`} onClick={event => {
          event.stopPropagation();
          // Restore the trigger before the confirmation dialog records its return focus.
          close();
          onDelete();
        }}>{deleteLabel}</button>
    </div>}
  </div>;
}
