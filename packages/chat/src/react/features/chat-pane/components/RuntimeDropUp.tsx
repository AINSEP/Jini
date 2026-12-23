import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { RemixIcon, infoTipBubbleStyle, useInfoTip, useAgentHandle } from '@jini-ai/ui';

import { agentHandleProps, agentHandleSegment } from '@jini-ai/core/agent-handles';
import { useRuntimeDropUp, type UseRuntimeDropUpResult } from '../hooks/useRuntimeDropUp.hooks.js';

export interface RuntimeDropUpProps {
  useAgentHandleHook?: typeof useAgentHandle;
  useRuntimeDropUpHook?: typeof useRuntimeDropUp;
  useInfoTipHook?: typeof useInfoTip;
  agentHandle?: string | false | undefined;
  /** Names both the trigger (with the current value appended) and the menu. */
  label: string;
  /** What the trigger shows: the current choice's display label. */
  valueLabel: string;
  /** A shorter form the trigger shows instead (e.g. "Opus 5.5"); the full `valueLabel` then
   *  appears in a hover/focus tooltip and stays the trigger's accessible name. */
  triggerLabel?: string | undefined;
  value: string | undefined;
  options: readonly { id: string; label: string }[];
  onSelect: (id: string) => void;
  /** Small muted line above the options (e.g. the model catalog's "Cached · …" note). */
  note?: string | undefined;
  /** Menu width cap in px; the menu is also clamped to the viewport. */
  width: number;
  className?: string;
  /** A host control shown under the choices, such as a settings button. Tab reaches it. */
  footer?: ReactNode;
}

type RuntimeDropUpTip = ReturnType<typeof useInfoTip>;

/** The full `valueLabel` in the same white bubble `InfoTip` uses, portalled to `document.body`. */
function RuntimeDropUpTipBubble({ tip, valueLabel }: { tip: RuntimeDropUpTip; valueLabel: string }): ReactNode {
  return createPortal(
    <span
      ref={tip.bubbleRef}
      className={tip.placement === 'below' ? 'jini-ui-info-tip-bubble jini-ui-info-tip-bubble-below' : 'jini-ui-info-tip-bubble'}
      role="presentation"
      aria-hidden="true"
      style={infoTipBubbleStyle(tip.coords)}
    >
      {valueLabel}
    </span>,
    document.body,
  );
}

interface RuntimeDropUpMenuProps {
  base: string | undefined;
  dropUp: UseRuntimeDropUpResult;
  label: string;
  value: string | undefined;
  options: RuntimeDropUpProps['options'];
  onSelect: (id: string) => void;
  note: string | undefined;
  footer: ReactNode;
}

function RuntimeDropUpMenu({ base, dropUp, label, value, options, onSelect, note, footer }: RuntimeDropUpMenuProps): ReactNode {
  if (!dropUp.open || !dropUp.position) return null;
  return (
    <div
      ref={dropUp.menuRef}
      id={dropUp.menuId}
      role="menu"
      aria-label={label}
      className="jini-runtime-dropup"
      style={dropUp.position}
      onKeyDown={dropUp.handleMenuKeyDown}
    >
      {note ? <div className="jini-runtime-dropup__note">{note}</div> : null}
      {options.map((option) => {
        const active = option.id === value;
        return (
          <button
            type="button"
            {...agentHandleProps({}, { base, action: `option-${agentHandleSegment({ value: option.id })}`, role: 'button', label: option.label })}
            role="menuitemradio"
            aria-checked={active}
            className={`jini-runtime-dropup__item${active ? ' is-active' : ''}`}
            key={option.id}
            onClick={() => dropUp.choose(() => onSelect(option.id))}
          >
            <span className="jini-runtime-dropup__item-label">{option.label}</span>
            {active ? <RemixIcon name="check-line" size={16} className="jini-runtime-check" /> : null}
          </button>
        );
      })}
      {footer ? <div className="jini-runtime-dropup__footer">{footer}</div> : null}
    </div>
  );
}

/**
 * A compact, borderless "Label ⌄" trigger in the composer bar that opens a menu of choices above
 * itself. Used for the model and the reasoning effort; the selection itself stays with the caller.
 *
 * @complexity Time/space: O(n) in the option count.
 */
export function RuntimeDropUp({
  useAgentHandleHook = useAgentHandle, useRuntimeDropUpHook = useRuntimeDropUp, useInfoTipHook = useInfoTip,
  agentHandle,
  label,
  valueLabel,
  triggerLabel,
  value,
  options,
  onSelect,
  note,
  width,
  className,
  footer,
}: RuntimeDropUpProps): ReactNode {
  const base = useAgentHandleHook({ agentHandle });
  const dropUp = useRuntimeDropUpHook({ width });
  const { open } = dropUp;
  // The same white bubble as `InfoTip` (its hook places it), rather than the browser's own title
  // tooltip; only when the trigger shows a shortened label, so there is something to reveal.
  const tip = useInfoTipHook({}, { placement: 'top' });
  const shortened = triggerLabel !== undefined && triggerLabel !== valueLabel;
  // No tip over the open menu, which already lists the full name.
  const tipVisible = shortened && !open;
  const showTip = () => { if (tipVisible) tip.show(); };

  return (
    <>
      <RuntimeDropUpTrigger base={base} dropUp={dropUp} tip={tip} shortened={shortened} showTip={showTip}
        label={label} valueLabel={valueLabel} triggerLabel={triggerLabel} className={className} />
      {tip.open && tipVisible ? <RuntimeDropUpTipBubble tip={tip} valueLabel={valueLabel} /> : null}
      <RuntimeDropUpMenu base={base} dropUp={dropUp} label={label} value={value} options={options} onSelect={onSelect} note={note} footer={footer} />
    </>
  );
}

function RuntimeDropUpTrigger({ base, dropUp, tip, shortened, showTip, label, valueLabel, triggerLabel, className }: {
  base: string | undefined; dropUp: UseRuntimeDropUpResult; tip: RuntimeDropUpTip; shortened: boolean; showTip: () => void;
  label: string; valueLabel: string; triggerLabel: string | undefined; className: string | undefined;
}): ReactNode {
  const { menuId, open, triggerRef, toggleOpen, handleTriggerKeyDown } = dropUp;
  return (
      <button
        {...agentHandleProps({}, { base, role: 'button', label })}
        ref={triggerRef}
        type="button"
        className={'jini-runtime-dropup-trigger' + (className ? ' ' + className : '')}
        aria-label={`${label}: ${valueLabel}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        {...(shortened ? {} : { title: valueLabel })}
        onClick={() => {
          tip.hide();
          toggleOpen();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') tip.hide();
          handleTriggerKeyDown(event);
        }}
        onMouseEnter={showTip}
        onMouseLeave={tip.leave}
        onFocus={showTip}
        onBlur={tip.hide}
      >
        <span ref={tip.iconRef} className="jini-runtime-dropup-trigger__label">{triggerLabel ?? valueLabel}</span>
        <RemixIcon name="arrow-down-s-line" size={15} className="jini-runtime-trigger__chevron" />
      </button>
  );
}
