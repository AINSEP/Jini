import type { PageContext } from '../navigation-tools.js';
import { publicElement, renderedElement } from './publication-filter.js';

const MAX_ID_LENGTH = 256;
const MAX_ITEMS = 50;
const PRIVATE_CONTEXT = '[data-agent-private], [data-agent-personalized], [data-agent-page="private"]';

interface PublishedItem {
  readonly id: string;
  readonly element: Element;
}

interface ContextSnapshot {
  readonly route: string;
  readonly tab?: string;
  readonly openRecord?: PublishedItem;
  readonly selection?: PublishedItem;
  readonly visibleItems?: readonly (PublishedItem & { readonly position: number })[];
}

interface ContextRegion {
  readonly element: Element;
  readonly read: () => ContextSnapshot;
  readonly modal?: boolean;
}

function emptyContext(): PageContext {
  return { route: '', tab: null, openRecord: null, selection: null, visibleItems: [] };
}

function isPublicContext(element: Element): boolean {
  return !element.closest(PRIVATE_CONTEXT) && publicElement({ element });
}

function publicId({ item, root }: { item: PublishedItem | undefined; root: Element }): string | null {
  if (!item || !root.contains(item.element) || !isPublicContext(item.element)) return null;
  return item.id.slice(0, MAX_ID_LENGTH);
}

function boundedContext({ element, read }: ContextRegion): PageContext {
  const { route, tab, openRecord, selection, visibleItems = [] } = read();
  return {
    route: route.slice(0, MAX_ID_LENGTH),
    tab: tab?.slice(0, MAX_ID_LENGTH) ?? null,
    openRecord: publicId({ item: openRecord, root: element }),
    selection: publicId({ item: selection, root: element }),
    visibleItems: visibleItems.slice(0, MAX_ITEMS).flatMap(item => {
      const id = publicId({ item, root: element });
      return id === null || !Number.isFinite(item.position) ? [] : [{ id, position: item.position }];
    }),
  };
}

function focusedRegion({ document, regions }: { document: Document; regions: ReadonlyMap<Element, ContextRegion> }) {
  for (let element = document.activeElement; element; element = element.parentElement) {
    const region = regions.get(element);
    // Focus inside a dialog belongs to the overlay, not its containing view.
    if (region) return region.modal ? undefined : region;
  }
  return undefined;
}

function activeRegion({ document, regions, focused }: { document: Document; regions: ReadonlyMap<Element, ContextRegion>; focused: ContextRegion | undefined }) {
  const rendered = [...regions.values()].filter(region => region.element.getRootNode() === document && renderedElement({ element: region.element }));
  // A visible private modal must still suppress the background publication.
  const modal = rendered.findLast(region => region.modal);
  if (modal) return modal;
  if (focused && rendered.includes(focused)) return focused;
  return rendered.at(-1);
}

/** Bind one reader to an authenticated document lifetime and publish only shareable identifiers. */
export function createDomPageContextReader(
  { document }: { document: Document },
  { signal }: { signal?: AbortSignal } = {},
) {
  const regions = new Map<Element, ContextRegion>();
  let focused: ContextRegion | undefined;
  let disposed = false;
  const onFocus = () => { focused = focusedRegion({ document, regions }) ?? focused; };
  function dispose() {
    disposed = true;
    document.removeEventListener('focusin', onFocus);
    signal?.removeEventListener('abort', dispose);
    regions.clear();
    focused = undefined;
  }
  if (signal?.aborted) dispose();
  else {
    document.addEventListener('focusin', onFocus);
    signal?.addEventListener('abort', dispose, { once: true });
  }
  return {
    publish(region: ContextRegion): () => void {
      if (disposed || region.element.ownerDocument !== document) return () => {};
      const owner = { ...region };
      if (focused?.element === owner.element) focused = owner.modal ? undefined : owner;
      regions.delete(owner.element);
      regions.set(owner.element, owner);
      onFocus();
      return () => {
        if (regions.get(owner.element) !== owner) return;
        regions.delete(owner.element);
        if (focused === owner) focused = undefined;
      };
    },
    readContext(): PageContext {
      if (disposed || document.visibilityState === 'hidden') return emptyContext();
      if (document.activeElement?.closest(PRIVATE_CONTEXT)) return emptyContext();
      const region = activeRegion({ document, regions, focused });
      return region && isPublicContext(region.element) ? boundedContext(region) : emptyContext();
    },
    dispose,
  };
}
