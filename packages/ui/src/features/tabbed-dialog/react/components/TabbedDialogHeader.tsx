import type { TabbedDialogTabMeta } from '../../types.js';
import type { ResolvedTabbedDialogLabels } from './tabbedDialogView.js';

interface TabbedDialogHeaderProps {
  /** Element id the dialog root's `aria-labelledby` points at. */
  id: string;
  activeTab: TabbedDialogTabMeta | undefined;
  labels: ResolvedTabbedDialogLabels;
}

/** The active tab's header, named by the dialog root. */
export function TabbedDialogHeader({ id, activeTab, labels }: TabbedDialogHeaderProps) {
  return (
    <header className="jini-tabbed-dialog-head" id={id}>
      <span className="jini-tabbed-dialog-kicker">{labels.kicker}</span>
      <div className="jini-tabbed-dialog-head-line">
        <h2>{activeTab?.title ?? activeTab?.label ?? ''}</h2>
        {activeTab?.subtitle ? <p className="jini-tabbed-dialog-subtitle">{activeTab.subtitle}</p> : null}
      </div>
    </header>
  );
}
