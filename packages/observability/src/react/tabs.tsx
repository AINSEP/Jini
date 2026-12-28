/** @file One row of tabs that scrolls sideways when narrow, moved through with the arrow keys. The
 * selected tab is kept in view. */
import { useEffect, useRef } from 'react';

export interface TabItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  /** How many rows are behind the tab. */
  readonly count?: string | undefined;
}

function destination(key: string, index: number, count: number): number | undefined {
  const destinations: Record<string, number> = { ArrowLeft: (index - 1 + count) % count, ArrowRight: (index + 1) % count, Home: 0, End: count - 1 };
  return Object.prototype.hasOwnProperty.call(destinations, key) ? destinations[key] : undefined;
}

/** Scrolls the row alone: `scrollIntoView` would also scroll the page to the tabs. The row fades out
 * over its end padding, so the selected tab is kept clear of that as well. */
function showSelected(list: HTMLElement | null): void {
  const tab = list?.querySelector('[aria-selected="true"]');
  if (!list || !tab) return;
  const outer = list.getBoundingClientRect();
  const inner = tab.getBoundingClientRect();
  const fade = Number.parseFloat(list.ownerDocument.defaultView?.getComputedStyle(list).paddingRight ?? '') || 0;
  const end = outer.right - fade;
  if (inner.left < outer.left) list.scrollLeft -= outer.left - inner.left;
  else if (inner.right > end) list.scrollLeft += inner.right - end;
}

export function TabRow({ items, selected, label, idPrefix, panelId, onSelect, second = false }: {
  items: readonly TabItem[];
  selected: string;
  label: string;
  idPrefix: string;
  panelId: string;
  onSelect: (id: string) => void;
  /** The lighter row inside a tab. */
  second?: boolean;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { showSelected(list.current); }, [selected]);
  return (
    <div ref={list} role="tablist" aria-label={label} className={second ? 'jini-obs-tabs jini-obs-tabs--second' : 'jini-obs-tabs'}>
      {items.map((item, index) => (
        <button
          key={item.id}
          id={`${idPrefix}-${item.id}`}
          type="button"
          role="tab"
          title={item.description}
          aria-selected={item.id === selected}
          aria-controls={panelId}
          tabIndex={item.id === selected ? 0 : -1}
          onClick={() => onSelect(item.id)}
          onKeyDown={event => {
            const target = items[destination(event.key, index, items.length) ?? -1];
            if (target === undefined) return;
            event.preventDefault();
            onSelect(target.id);
            event.currentTarget.ownerDocument.getElementById(`${idPrefix}-${target.id}`)?.focus();
          }}
        >
          {item.label}
          {item.count === undefined ? null : <> <span className="jini-obs-count">{item.count}</span></>}
        </button>
      ))}
    </div>
  );
}
