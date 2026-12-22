import { observed } from '@jini-ai/core/errors/idioms';
import type { ComponentType, ReactNode } from 'react';
import type { AdminNavGroup } from '../../core/manifest/rules.js';
import type { SortableTranslate } from './sidebar-customization-kit.js';
import type { SidebarCustomizationState } from './use-sidebar-customization.js';

/** The props of the shared kit checkbox this list needs, so a host can pass that component as is. */
type SidebarCheckboxProps = {
  label: string;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (required: { checked: boolean }) => void;
};

/** The same markup and classes as the shared kit checkbox, so a host theme for that one applies. */
function DefaultSidebarCheckbox({ label, checked, disabled, onCheckedChange }: SidebarCheckboxProps): ReactNode {
  return (
    <label className="jini-checkbox-field">
      <input type="checkbox" className="jini-checkbox" checked={checked} disabled={disabled}
        onChange={(event) => onCheckedChange({ checked: event.currentTarget.checked })} />
      {label}
    </label>
  );
}

export interface SidebarLinksOptions {
  /** `page` leaves scrolling to the host page; by default the list scrolls in its own capped box. */
  readonly linksScroll?: 'self' | 'page';
  /** The host's themed checkbox for each link. */
  readonly Checkbox?: ComponentType<SidebarCheckboxProps>;
}

export function SidebarLinks({ groups, state, translate, linksScroll, Checkbox = DefaultSidebarCheckbox }: SidebarLinksOptions & {
  groups: readonly AdminNavGroup[];
  state: SidebarCustomizationState;
  translate: SortableTranslate | undefined;
}): ReactNode {
  const hidden = new Set(state.prefs.hiddenItemIds);
  const ownScroll = linksScroll === 'page' ? {} : { maxHeight: '28vh', overflow: 'auto' };
  return (
    <details className="jini-admin-sidebar-links">
      <summary style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>{translate?.('Sidebar links') ?? 'Sidebar links'}</summary>
      <div className="jini-admin-sidebar-link-options" style={{ display: 'grid', gap: '0.25rem', ...ownScroll }}>
        {groups.flatMap(({ items }) => items.map(({ id, label }) => (
          <Checkbox key={id} label={label} checked={!hidden.has(id)} disabled={!state.ready} onCheckedChange={({ checked }) => {
            observed({ promise: state.apply({ type: 'visibility', itemId: id, visible: checked }) });
          }} />
        )))}
        <button type="button" disabled={!state.ready} onClick={() => observed({ promise: state.apply({ type: 'reset' }) })}>
          {translate?.('Reset sidebar links') ?? 'Reset sidebar links'}
        </button>
      </div>
    </details>
  );
}
