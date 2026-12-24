import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { OfficeError } from '../../core/errors.js';
import type { DecksBridge } from '../../slides.js';
import { DefaultDialogClose, DefaultEmptyState, DefaultFileDropHint, DefaultGlyph, DefaultIconButton, DefaultPageHeading } from './default-controls.js';
import { slideError } from './live-decks.js';
import type { DocumentsUi } from './ports.js';
import { slidesEs } from './slides-i18n.js';

/**
 * The page can show another route than the address, because a tab opens the deck list without changing
 * the hash. A link to the hash already in the address fires no `hashchange`, so its click counts as one.
 */
const subscribeHash = (change: () => void) => {
  const followed = ({ target, defaultPrevented, ctrlKey, metaKey, shiftKey }: MouseEvent) => {
    if (defaultPrevented || ctrlKey || metaKey || shiftKey) return;
    const link = (target as Element).closest('a');
    if (link?.hash && link.getAttribute('href') === window.location.hash) change();
  };
  window.addEventListener('hashchange', change);
  document.addEventListener('click', followed);
  return () => {
    window.removeEventListener('hashchange', change);
    document.removeEventListener('click', followed);
  };
};

function deliverDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  // Give the browser time to take ownership of the download URL.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function useLibraryQuery<T>({ read }: { read: () => Promise<T> }) {
  const [result, setResult] = useState<{ data?: T; error?: string }>();
  useEffect(() => {
    let active = true;
    void read().then(data => {
      if (active) setResult({ data });
    }, (error: unknown) => {
      if (active) setResult({ error: slideError(error, 'Could not read Library files.') });
    });
    return () => { active = false; };
  }, [read]);
  return result;
}

/** Runs one file action at a time, and keeps what it reported or why it failed. */
function useLibraryAction(): ReturnType<DocumentsUi['useLibraryAction']> {
  const [state, setState] = useState({ busy: false, status: '', error: '' });
  const running = useRef(false);
  const run = useCallback(async ({ work }: { work: () => Promise<string | void> }) => {
    if (running.current) return;
    running.current = true;
    setState({ busy: true, status: '', error: '' });
    try {
      const status = await work();
      setState({ busy: false, status: status || '', error: '' });
    } catch (failure) {
      setState({ busy: false, status: '', error: slideError(failure, 'Could not import this file.') });
    } finally {
      running.current = false;
    }
  }, []);
  return { run, ...state };
}

/** Takes files dropped from the computer. Other drags, such as moved text, are left alone. */
function useFileDrop(receive: (files: File[]) => void, disabled = false): ReturnType<DocumentsUi['useFileDrop']> {
  const [over, setOver] = useState(false);
  const takes = (event: DragEvent) => !disabled && event.dataTransfer.types.includes('Files');
  return {
    over: over && !disabled,
    handlers: {
      onDragOverCapture: (event) => {
        if (!takes(event)) return;
        event.preventDefault();
        setOver(true);
      },
      onDragLeaveCapture: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      },
      onDropCapture: (event) => {
        setOver(false);
        if (!takes(event)) return;
        event.preventDefault();
        receive([...event.dataTransfer.files]);
      },
    },
  };
}

type Options = {
  locale?: string | undefined;
  translate?: ((text: string) => string) | undefined;
  /** The page hash to show before the first `hashchange`. */
  initialHash?: string | undefined;
  /** Replaces any default, such as `IconButton` or `composeForAssistant`. */
  overrides?: Partial<DocumentsUi> | undefined;
};

function translator({ locale = 'en', translate }: Options): ReturnType<DocumentsUi['useT']> {
  const translations: Record<string, string> = locale.startsWith('es') ? slidesEs : {};
  return (message, values) => {
    const hosted = translate?.(message);
    const text = hosted && hosted !== message ? hosted : translations[message] ?? message;
    return text.replace(/\{(\w+)\}/gu, (token, key: string) => String(values?.[key] ?? token));
  };
}

/**
 * A working `DocumentsUi` from the two host functions every Slides page needs. Create it once,
 * outside render: the hooks and components it returns keep the editor's state.
 */
export function createDocumentsUi({ decks, invoke }: {
  decks: DecksBridge; invoke: (tool: string, input: object) => Promise<unknown>;
}, options: Options = {}): DocumentsUi {
  const locale = options.locale ?? 'en';
  const t = translator(options);
  return {
    IconButton: DefaultIconButton, Glyph: DefaultGlyph, DialogX: DefaultDialogClose, FileDropHint: DefaultFileDropHint,
    PageHeading: DefaultPageHeading, EmptyState: DefaultEmptyState, deliverDownload, useLibraryQuery,
    slideAssets: {
      chart: (source) => decks.request({ type: 'chart', source }),
      image: (reference) => decks.request({ type: 'image', reference: reference as `LIB:${string}` }),
    },
    createDeck: (title) => decks.request({ type: 'create', title }),
    editDeck: (input) => decks.request(input),
    invoke: (key, input) => invoke(key, input) as never,
    exportDeck: (input) => decks.request({ ...input, type: 'export' }),
    useT: () => t,
    useFormats: () => ({ t, locale, number: (value) => new Intl.NumberFormat(locale).format(value) }),
    usePageHash: () => {
      const [current, setCurrent] = useState(() => options.initialHash ?? window.location.hash);
      useEffect(() => subscribeHash(() => setCurrent(window.location.hash)), []);
      return current;
    },
    useFileDrop,
    useLibraryAction,
    pageEntity: ({ id, kind }, selected) => ({ 'data-record-id': id, 'data-record-kind': kind, 'data-selected': selected ? 'true' : undefined }),
    // A silent default would close the markup dialog as if the request had reached an assistant.
    composeForAssistant: () => { throw new OfficeError('missing-capability', 'The markup was saved, but no assistant is connected to send it to.'); },
    importMessage: () => '',
    dropLibraryFiles: async () => { throw new OfficeError('missing-capability', 'The host has not provided file import.'); },
    ...options.overrides,
  };
}
