/** @file One row of tabs, moved through with the arrow keys. A row that does not fit wraps onto more
 * lines instead of scrolling sideways, so that no tab is cut off or hidden.
 *
 * Previously: One row of tabs that scrolls sideways when narrow, moved through with the arrow keys. The
 * selected tab is kept in view.
 * The old scroll behavior had a page-position constraint: Scrolls the row alone: `scrollIntoView` would also scroll the page to the tabs. The row fades out
 * over its end padding, so the selected tab is kept clear of that as well.
 * Wrapping satisfies both visibility and page-position constraints without adjusting scroll. */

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
  return (
    <div role="tablist" aria-label={label} className={second ? 'jini-obs-tabs jini-obs-tabs--second' : 'jini-obs-tabs'}>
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
          // A browser counts a clicked tab as keyboard-focused from the next key press on, and would
          // box it then. The mark keeps that box off until the arrow keys or a new focus move here.
          onClick={event => {
            if (event.detail > 0) event.currentTarget.dataset.pointer = '';
            onSelect(item.id);
          }}
          onBlur={event => { delete event.currentTarget.dataset.pointer; }}
          onKeyDown={event => {
            const target = items[destination(event.key, index, items.length) ?? -1];
            if (target === undefined) return;
            event.preventDefault();
            delete event.currentTarget.dataset.pointer;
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
