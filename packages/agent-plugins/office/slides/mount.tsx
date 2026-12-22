import { createRoot } from 'react-dom/client';
import { OfficeError } from '@jini-ai/office/storage';
import {
  createDocumentsUi, DeckFilmstrip, DeckInspector, DeckStage, DeckStatus, DeckToolbar, SlidesPage,
  type DeckActionId, type DocumentsUi, type OfficeBridge,
} from '@jini-ai/office/slides/react';

type MountOptions = {
  root: HTMLElement;
  invoke?: (tool: string, input: object) => Promise<unknown>;
  onChanged?: OfficeBridge['decks']['onChanged'];
  locale?: string;
  library?: Pick<OfficeBridge, 'library' | 'sheets'>;
  ui?: Partial<DocumentsUi>;
  initialHash?: string;
  translate?: (text: string) => string;
  /** Orders the built-in toolbar buttons and menu entries. */
  toolbar?: { buttons?: DeckActionId[]; menu?: DeckActionId[] };
};

const mutations = new Set(['create', 'add_slide', 'update_slide', 'apply_theme', 'rename', 'move_slide', 'move_to', 'remove_slide', 'duplicate_slide', 'set_style', 'undo']);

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

export function mountSlides(options: MountOptions) {
  const root = createRoot(options.root);
  const { invoke, toolbar } = options;
  const host = invoke && { invoke, decks: bindTransport(invoke, options.onChanged) };
  root.render(host
    ? <SlidesPage bridge={{ ...options.library, decks: host.decks }} editor={toolbar && toolbarLayout(toolbar)}
      ui={createDocumentsUi(host, { locale: options.locale, translate: options.translate, initialHash: options.initialHash, overrides: options.ui })} />
    : <p role="status">Slides are unavailable in this host.</p>);
  return { destroy: () => root.unmount() };
}
