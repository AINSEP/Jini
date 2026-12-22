import { createRoot } from 'react-dom/client';
import { useEffect, useState, type ComponentProps } from 'react';
import { OfficeError } from '@jini-ai/office/storage';
import { SlidesPage, slidesEs, type DocumentsUi, type OfficeBridge } from '@jini-ai/office/slides/react';

type MountOptions = {
  root: HTMLElement;
  invoke?: (tool: string, input: object) => Promise<unknown>;
  onChanged?: OfficeBridge['decks']['onChanged'];
  deleteDeck?: OfficeBridge['deleteDeck'];
  onRequestDelete?: ComponentProps<typeof SlidesPage>['onRequestDelete'];
  locale?: string;
  library?: Pick<OfficeBridge, 'library' | 'sheets'>;
  ui?: Partial<DocumentsUi>;
  initialHash?: string;
  translate?: (text: string) => string;
};

const mutations = new Set(['create', 'add_slide', 'update_slide', 'apply_theme', 'rename', 'move_slide', 'move_to', 'remove_slide', 'duplicate_slide', 'set_style', 'undo']);
const subscribeHash = (change: () => void) => {
  window.addEventListener('hashchange', change);
  return () => window.removeEventListener('hashchange', change);
};
const hash = () => window.location.hash;

function deliverDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  // Give the browser time to take ownership of the download URL.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function nativeChrome(): Pick<DocumentsUi, 'IconButton' | 'Glyph' | 'DialogX' | 'FileDropHint' | 'PageHeading' | 'EmptyState'> {
  return {
    IconButton: ({ label, icon: _icon, ...props }) => <button type="button" {...props}>{label}</button>,
    Glyph: () => <span aria-hidden>←</span>,
    DialogX: ({ onClose, disabled, label }) => <button type="button" disabled={disabled} onClick={onClose}>{label ?? 'Close'}</button>,
    FileDropHint: ({ label }) => <p>{label}</p>,
    PageHeading: ({ title, actions }) => <header className="jini-office-slide-toolbar"><h1>{title}</h1>{actions}</header>,
    EmptyState: ({ title, hint }) => <section><h2>{title}</h2><p>{hint}</p></section>,
  };
}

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

function useLibraryQuery<T>({ read }: { read: () => Promise<T> }) {
  const [result, setResult] = useState<{ data?: T; error?: string }>();
  useEffect(() => {
    let active = true;
    void read().then(data => {
      if (active) setResult({ data });
    }, (error: unknown) => {
      if (active) setResult({ error: error instanceof Error ? error.message : 'Could not read Library files.' });
    });
    return () => { active = false; };
  }, [read]);
  return result;
}

function bindUi(options: MountOptions, decks: OfficeBridge['decks'], invoke: NonNullable<MountOptions['invoke']>): DocumentsUi {
  const locale = options.locale ?? 'en';
  const translations: Record<string, string> = locale.startsWith('es') ? slidesEs : {};
  const t: ReturnType<DocumentsUi['useT']> = (message, values) => {
    const hosted = options.translate?.(message);
    const text = hosted && hosted !== message ? hosted : translations[message] ?? message;
    return text.replace(/\{(\w+)\}/gu, (token, key: string) => String(values?.[key] ?? token));
  };
  const slideAssets: DocumentsUi['slideAssets'] = {
    chart: (source) => decks.request({ type: 'chart', source }),
    image: (reference) => decks.request({ type: 'image', reference: reference as `LIB:${string}` }),
  };
  return {
    ...nativeChrome(), slideAssets, deliverDownload,
    createDeck: (title) => decks.request({ type: 'create', title }),
    editDeck: (input) => decks.request(input),
    invoke: (key, input) => invoke(key, input) as never,
    exportDeck: (input) => decks.request({ ...input, type: 'export' }),
    useT: () => t,
    useFormats: () => ({ t, locale, number: (value) => new Intl.NumberFormat(locale).format(value) }),
    usePageHash: () => {
      const [current, setCurrent] = useState(() => options.initialHash ?? hash());
      useEffect(() => subscribeHash(() => setCurrent(hash())), []);
      return current;
    },
    useFileDrop: () => ({ over: false, handlers: {} }),
    useLibraryQuery,
    useLibraryAction: () => ({ run: async () => {}, error: '', status: '', busy: false }),
    pageEntity: ({ id, kind }, selected) => ({ 'data-record-id': id, 'data-record-kind': kind, 'data-selected': selected ? 'true' : undefined }),
    composeForAssistant: () => {},
    importMessage: () => '',
    dropLibraryFiles: async () => { throw new OfficeError('missing-capability', 'The host has not provided file import.'); },
    ...options.ui,
  };
}

export function mountSlides(options: MountOptions) {
  const root = createRoot(options.root);
  const { invoke } = options;
  const decks = invoke && bindTransport(invoke, options.onChanged);
  root.render(decks && invoke
    ? <SlidesPage ui={bindUi(options, decks, invoke)} bridge={{ ...options.library, decks, deleteDeck: options.deleteDeck }} onRequestDelete={options.onRequestDelete} />
    : <p role="status">Slides are unavailable in this host.</p>);
  return { destroy: () => root.unmount() };
}
