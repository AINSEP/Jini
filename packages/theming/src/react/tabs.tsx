import { resolveActiveTabId } from '@jini-ai/core/text';
import { useId, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';

export type AppearanceTab = { id: string; label: string; content: ReactNode };

/** A host's own tab. The page's tabs are `ui`, `themes` and `files`. */
export type AppearanceHostTab = AppearanceTab & {
  /** Id of the tab to sit in front of; at the end when left out or unknown. */
  before?: string;
};

export type AppearanceTabControl = {
  /** The current tab's id. Leave it out to let the page keep track. */
  tab?: string;
  onTabChange?: (id: string) => void;
};

export function placeTabs(builtIn: readonly AppearanceTab[], extra: readonly AppearanceHostTab[]): AppearanceTab[] {
  const tabs = [...builtIn];
  for (const { before, ...tab } of extra) {
    // Two tabs with one id could not be told apart when selecting.
    if (tabs.some(item => item.id === tab.id)) throw new Error(`Appearance tab ids must be unique: "${tab.id}" is used twice.`);
    const at = tabs.findIndex(item => item.id === before);
    tabs.splice(at < 0 ? tabs.length : at, 0, tab);
  }
  return tabs;
}

function targetIndex(key: string, index: number, count: number): number | undefined {
  const targets: Record<string, number> = { ArrowLeft: index + count - 1, ArrowRight: index + 1, Home: 0, End: count - 1 };
  return Object.hasOwn(targets, key) ? targets[key]! % count : undefined;
}

export function Tabs({ tabs, label, tab, onTabChange }: AppearanceTabControl & {
  tabs: readonly AppearanceTab[]; label: string;
}): ReactElement {
  const prefix = useId();
  const [own, setOwn] = useState('ui');
  const active = resolveActiveTabId({ tabId: tab ?? own, validIds: tabs.map(item => item.id), defaultId: 'ui' });
  const select = (id: string) => { setOwn(id); onTabChange?.(id); };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = targetIndex(event.key, index, tabs.length);
    if (next === undefined) return;
    event.preventDefault();
    (event.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
    select(tabs[next]!.id);
  };
  return <>
    <div className="jini-ui-tab-bar jini-appearance-tabs" role="tablist" aria-label={label}>
      {tabs.map((item, index) => <button key={item.id} type="button" role="tab" className="jini-ui-tab-bar-item"
        id={`${prefix}-tab-${index}`} aria-controls={`${prefix}-panel`} aria-selected={item.id === active}
        tabIndex={item.id === active ? 0 : -1} onClick={() => select(item.id)}
        onKeyDown={event => onKeyDown(event, index)}>{item.label}</button>)}
    </div>
    <div className="jini-appearance-panel" role="tabpanel" tabIndex={0} id={`${prefix}-panel`}
      aria-labelledby={`${prefix}-tab-${tabs.findIndex(item => item.id === active)}`}>
      {tabs.find(item => item.id === active)?.content}
    </div>
  </>;
}
