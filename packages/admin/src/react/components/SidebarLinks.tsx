import { observed } from '@jini-ai/core/errors/idioms';
import type { ReactNode } from 'react';
import type { AdminNavGroup } from '../../core/manifest/rules.js';
import type { SidebarCustomizationOptions } from './sidebar-preferences.js';
import type { SidebarCustomizationState } from './use-sidebar-customization.js';

export function SidebarLinks({ groups, state, translate }: {
  groups: readonly AdminNavGroup[];
  state: SidebarCustomizationState;
  translate: SidebarCustomizationOptions['translate'];
}): ReactNode {
  const hidden = new Set(state.prefs.hiddenItemIds);
  return (
    <details className="jini-admin-sidebar-links">
      <summary style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>{translate?.('Sidebar links') ?? 'Sidebar links'}</summary>
      <div className="jini-admin-sidebar-link-options" style={{ display: 'grid', gap: '0.25rem', maxHeight: '28vh', overflow: 'auto' }}>
        {groups.flatMap(({ items }) => items.map(({ id, label }) => (
          <label key={id}>
            <input type="checkbox" checked={!hidden.has(id)} disabled={!state.ready} onChange={(event) => {
              observed({ promise: state.apply({ type: 'visibility', itemId: id, visible: event.currentTarget.checked }) });
            }} />
            {label}
          </label>
        )))}
        <button type="button" disabled={!state.ready} onClick={() => observed({ promise: state.apply({ type: 'reset' }) })}>
          {translate?.('Reset sidebar links') ?? 'Reset sidebar links'}
        </button>
      </div>
    </details>
  );
}
