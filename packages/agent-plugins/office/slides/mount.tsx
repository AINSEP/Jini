import type { ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { OfficeError } from '@jini-ai/office/storage';
import {
  createDocumentsUi, DeckFilmstrip, DeckInspector, DeckStage, DeckStatus, DeckToolbar, SlidesPage,
  type DeckActionId, type DocumentsUi, type OfficeBridge, type SlideSorterProps,
} from '@jini-ai/office/slides/react';
import { emptySortableOrder } from '@jini-ai/ui/sortable';
import { SortableGroup, SortableGroups, SortableItem } from '@jini-ai/ui/sortable/react';

type MountOptions = {
  root: HTMLElement;
  invoke?: (tool: string, input: object) => Promise<unknown>;
  onChanged?: OfficeBridge['decks']['onChanged'];
  importPresentation?: NonNullable<OfficeBridge['importPresentation']>;
  deleteDeck?: OfficeBridge['deleteDeck'];
  onRequestDelete?: ComponentProps<typeof SlidesPage>['onRequestDelete'];
  onLeaveSave?: OfficeBridge['onLeaveSave'];
  guardClose?: OfficeBridge['guardClose'];
  locale?: string;
  library?: Pick<OfficeBridge, 'library' | 'sheets'>;
  ui?: Partial<DocumentsUi>;
  initialHash?: string;
  translate?: (text: string) => string;
  /** Orders the built-in toolbar buttons and menu entries. */
  toolbar?: { buttons?: DeckActionId[]; menu?: DeckActionId[] };
};

const mutations = new Set(['create', 'add_slide', 'update_slide', 'apply_theme', 'rename', 'move_slide', 'move_to', 'remove_slide', 'duplicate_slide', 'replace_text', 'set_style', 'undo', 'restore']);

function bindTransport(invoke: NonNullable<MountOptions['invoke']>, onChanged?: MountOptions['onChanged']): OfficeBridge['decks'] {
  const listeners = new Set<() => void>();
  return {
    request: async ({ type, ...input }) => {
      const result = await invoke(`deck.${type}`, input);
      // The hosted page needs the complete desktop response, including slide contents.
      if (type === 'list' && !Array.isArray(result)) throw new OfficeError('bad-format', 'The Slides page requires user-session tool responses.');
      if (mutations.has(type)) for (const changed of listeners) changed();
      return result as never;
    },
    onChanged: ({ listener }) => {
      listeners.add(listener);
      const unsubscribe = onChanged?.({ listener });
      return () => { listeners.delete(listener); unsubscribe?.(); };
    },
  };
}

/** Drag to reorder for the filmstrip. There is no default slide order, so no move menu. */
function createSlideSorter(overlayContainer: Element) {
  const order = emptySortableOrder();
  return function SlideSorter({ label, disabled, items, onMove, renderItem, renderPreview, translate }: SlideSorterProps) {
    return <SortableGroups label={label} disabled={disabled} menu={false} order={order} translate={translate}
      overlayContainer={overlayContainer} renderPreview={(target) => target.kind === 'item' ? renderPreview?.(target.id) : undefined} onOrderChange={(next, { command }) => {
        if (command.type === 'move-item') onMove(command.item, (next.groups[0]?.items.indexOf(command.item) ?? -1) + 1);
      }}>
      <SortableGroup id="slides" label={label} header={null}>
        {items.map((item) => <SortableItem key={item.id} id={item.id} label={item.label}>{renderItem(item.id)}</SortableItem>)}
      </SortableGroup>
    </SortableGroups>;
  };
}

/** The default layout with the host's choice of built-in toolbar actions. */
function toolbarLayout({ buttons, menu }: NonNullable<MountOptions['toolbar']>) {
  return <>
    <DeckToolbar buttons={buttons} menu={menu} />
    <div className="jini-office-slide-workspace">
      <DeckFilmstrip />
      <DeckStage />
      <DeckInspector><DeckStatus /></DeckInspector>
    </div>
  </>;
}

/** The surrounding app already names this page, so the list keeps its heading for screen readers only. */
const ListHeading: DocumentsUi['PageHeading'] = ({ title, actions }) =>
  <header className="jini-office-slide-toolbar is-title-hidden"><h2 className="jini-office-deck-heading">{title}</h2>{actions}</header>;

export function mountSlides(options: MountOptions) {
  const root = createRoot(options.root);
  const { deleteDeck, guardClose, importPresentation, invoke, onLeaveSave, toolbar } = options;
  const host = invoke && { invoke, decks: bindTransport(invoke, options.onChanged) };
  const overrides = { SlideSorter: createSlideSorter(options.root), PageHeading: ListHeading, ...options.ui };
  root.render(host
    ? <SlidesPage bridge={{
        ...options.library, decks: host.decks, deleteDeck,
        ...(importPresentation && { importPresentation }),
        ...(onLeaveSave && { onLeaveSave }),
        ...(guardClose && { guardClose }),
      }}
      headingLevel={2} onRequestDelete={options.onRequestDelete} editor={toolbar && toolbarLayout(toolbar)}
      ui={createDocumentsUi(host, { locale: options.locale, translate: options.translate, initialHash: options.initialHash, overrides })} />
    : <p role="status">Slides are unavailable in this host.</p>);
  return { destroy: () => root.unmount() };
}
