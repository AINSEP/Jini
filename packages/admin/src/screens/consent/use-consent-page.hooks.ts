import { withoutUndefined } from '@jini-ai/core/records';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BEFORE_LINK_NAVIGATION_EVENT, type BeforeLinkNavigationEvent } from '../../browser/navigation.js';
import type { AdminKitHooks } from '../../react/kit.js';
import type { ConsentFieldProblem, ConsentSettingsView } from '@jini-ai/core/contracts/site/cookie-consent-react';

import { createConsentAutosave, type ConsentAutosave, type ConsentTimers } from './consent-autosave.js';
import { canPublishConsent, consentStatusKey, type ConsentErrors, type ConsentSaveState } from './rules.js';
import type { ConsentEditorLimits, ConsentReadiness, ConsentRevisionsPort, ConsentSettingsSnapshot } from './settings.hooks.js';

import { type Translate } from '@jini-ai/core/text';
/**
 * @file State for the Cookie Consent page. The page edits one draft revision (autosaved, see
 * `consent-autosave.ts`) and publishes it explicitly; the live site changes only on Publish. All
 * I/O goes through {@link ConsentRevisionsPort}; the page and its tabs are markup only. The host's
 * {@link ConsentErrors} reads every failure, so its own error class never enters this package.
 */

export interface ConsentPageController {
  loadError: string | null;
  editor: ConsentEditorLimits | null;
  /** `null` until the first load. Draft first, else the live (published or legacy) settings. */
  value: ConsentSettingsView | null;
  onChange(required: { patch: Partial<ConsentSettingsView> }, optional?: Record<string, never>): void;
  /** The saved draft's blocking problems; Publish stays off while there are any. */
  problems: ConsentFieldProblem[];
  saveState: ConsentSaveState;
  saveError: string | null;
  /** Edits the server does not hold yet: waiting, on their way, or refused. */
  unsaved?: boolean | undefined;
  /** The newest saved draft revision, or null before the first save. */
  draftId: string | null;
  hasUnpublished: boolean;
  everPublished: boolean;
  /** Whether the banner is on for visitors right now. */
  liveEnabled: boolean;
  canPublish: boolean;
  publishing: boolean;
  publishError: string | null;
  /** Bumps after each publication so readiness can refresh. */
  publishedCount: number;
  publish(): Promise<void>;
  reload(): void;
  /** The person agreed to leave without the edits the last save refused, so leaving does not send them again. */
  discardRefused?(): void;
}

/** Tells the operator that the save made while leaving the screen failed; the page itself is gone by then. */
export type ConsentLeaveSaveFailed = (required: { message: string }) => void;

/** The browser's own notice, like the native prompt of the unsaved-changes guard: it needs no mounted page. */
function alertLeaveSaveFailed({ message }: { message: string }): void {
  globalThis.alert(message);
}

interface Heads { draftId: string | null; publishedId: string | null }

/** Loads the revisions, autosaves edits as a draft and publishes it on request.
 * @complexity O(1) per edit; one request in flight at a time. */
export function useConsentPage({ port, t, errors }: { port: ConsentRevisionsPort; t: Translate; errors: ConsentErrors }, { delayMs, timers, onLeaveSaveFailed = alertLeaveSaveFailed }: { delayMs?: number | undefined; timers?: ConsentTimers | undefined; onLeaveSaveFailed?: ConsentLeaveSaveFailed | undefined } = {}): ConsentPageController {
  const {
    loadNonce, setLoadNonce, snapshot, setSnapshot, loadError, setLoadError, value, setValue, heads, setHeads, problems, setProblems, saveState, setSaveState,
    settled, setSettled, saveError, setSaveError, publishing, setPublishing, publishError, setPublishError, liveEnabled, setLiveEnabled, publishedCount,
    setPublishedCount, valueRef, autosave, currentLoadNonce, loadInputs,
  } = useConsentEditorState({ t, errors, delayMs, timers, onLeaveSaveFailed });
  useConsentDraftLoad({ loadInputs, setLoadError, port, currentLoadNonce, loadNonce, valueRef, setSnapshot, setValue, setHeads, setLiveEnabled, setProblems, setSaveState, setSettled, setSaveError, setPublishError, autosave });

  const hasUnpublished = heads.draftId !== null && heads.draftId !== heads.publishedId;

  function onChange({ patch }: { patch: Partial<ConsentSettingsView> }) {
    if (!valueRef.current || saveState === 'conflict') return;
    const saver = autosave.current;
    if (!saver) throw new Error('cookie consent editor has no autosave');
    valueRef.current = { ...valueRef.current, ...patch };
    setValue(valueRef.current);
    setSettled(false);
    setPublishError(null);
    saver.change({ config: valueRef.current });
  }
  const { canPublish, publish } = createConsentPublisher({
    saveState, settled, hasUnpublished, problems, publishing, heads, valueRef, autosave, setPublishing, setPublishError, port, setHeads, setLiveEnabled,
    setPublishedCount, setSaveState, t, errors,
  });

  return {
    loadError, editor: snapshot?.editor ?? null, value, onChange, problems, saveState, saveError, unsaved: !settled,
    draftId: heads.draftId, hasUnpublished, everPublished: heads.publishedId !== null, liveEnabled, canPublish, publishing, publishError, publishedCount,
    publish, reload: () => setLoadNonce(nonce => nonce + 1), discardRefused: () => autosave.current?.discardRefused(),
  };
}

function createConsentPublisher(
  {
    saveState, settled, hasUnpublished, problems, publishing, heads, valueRef, autosave, setPublishing, setPublishError, port, setHeads, setLiveEnabled,
    setPublishedCount, setSaveState, t, errors,
  }:
    Pick<ReturnType<typeof useConsentEditorState>, "saveState" | "settled" | "problems" | "publishing" | "heads" | "valueRef" | "autosave" | "setPublishing"
    | "setPublishError" | "setHeads" | "setLiveEnabled" | "setPublishedCount" | "setSaveState"> &
    Pick<Parameters<typeof useConsentPage>[0], "port" | "t" | "errors"> &
    { hasUnpublished: boolean }
) {
  const canPublish = canPublishConsent({ saveState, settled, hasUnpublished, problems, publishing });

  async function publish() {
    if (!canPublish) return;
    // canPublish implies a saved, loaded draft: draftId, the value and autosave all exist.
    const draftId = heads.draftId;
    if (draftId === null) throw new Error('cookie consent publish has no draft id');
    // Read before the await: the published row is this draft as it stood now, not an edit made mid-publish.
    const publishedValue = valueRef.current;
    if (publishedValue === null) throw new Error('cookie consent publish has no settings');
    const saver = autosave.current;
    if (!saver) throw new Error('cookie consent publish has no autosave');
    setPublishing(true);
    setPublishError(null);
    try {
      await port.publish({ draftId, expectedPublishedId: heads.publishedId });
      // An autosave may have stored a newer draft while this ran; its id must survive.
      setHeads(current => ({ ...current, publishedId: draftId }));
      setLiveEnabled(publishedValue.enabled);
      setPublishedCount(count => count + 1);
    } catch (error) {
      if (errors.isConflict({ error })) { saver.stop(); setSaveState('conflict'); }
      else setPublishError(errors.describe({ error, fallback: t("Couldn't publish.") }));
    } finally {
      setPublishing(false);
    }
  }
  return { canPublish, publish };
}

function useConsentDraftLoad(
  { loadInputs, setLoadError, port, currentLoadNonce, loadNonce, valueRef, setSnapshot, setValue, setHeads, setLiveEnabled, setProblems, setSaveState, setSettled, setSaveError, setPublishError, autosave }:
    Pick<ReturnType<typeof useConsentEditorState>, "loadInputs" | "setLoadError" | "currentLoadNonce" | "loadNonce" | "valueRef" | "setSnapshot" | "setValue" | "setHeads" | "setLiveEnabled" | "setProblems" | "setSaveState" | "setSettled" | "setSaveError" | "setPublishError" | "autosave"> & Pick<Parameters<typeof useConsentPage>[0], "port">
) {
  const closing = useRef<Promise<void> | null>(null);
  useEffect(() => {
    const { t, errors, delayMs, timers } = loadInputs.current;
    let alive = true;
    setLoadError(null);
    const read = () => port.get();
    // A reload reads only after the save it may have set off has settled, so it never shows older settings.
    (closing.current ? closing.current.then(read, read) : read()).then(loaded => {
      if (!alive || currentLoadNonce.current !== loadNonce) return;
      const draftId = loaded.draft?.id ?? null;
      valueRef.current = loaded.draft?.config ?? loaded.effective;
      setSnapshot(loaded);
      setValue(valueRef.current);
      setHeads({ draftId, publishedId: loaded.published?.id ?? null });
      setLiveEnabled(loaded.effective.enabled);
      setProblems([]); setSaveState('idle'); setSettled(true); setSaveError(null); setPublishError(null);
      autosave.current = createConsentAutosave({ port, draftId, isConflict: errors.isConflict, events: {
        onSaving: () => { if (alive) setSaveState('saving'); },
        onSaved: ({ result, settled: done }) => {
          if (!alive) return;
          const savedDraftId = result.revision.id;
          setHeads(current => ({ ...current, draftId: savedDraftId }));
          setProblems(result.blockingProblems);
          if (done) { setSaveState('saved'); setSettled(true); }
        },
        onConflict: () => {
          if (alive) setSaveState('conflict');
          else loadInputs.current.onLeaveSaveFailed({ message: t(consentStatusKey({ saveState: 'conflict', hasUnpublished: true, everPublished: false })) });
        },
        onError: ({ error }) => {
          const message = errors.describe({ error, fallback: t("Couldn't save.") });
          if (alive) { setSaveState('error'); setSaveError(message); }
          else loadInputs.current.onLeaveSaveFailed({ message });
        },
      } }, withoutUndefined({ source: { delayMs, ...(timers ? { timers } : {}) } }));
    }, error => { if (alive && currentLoadNonce.current === loadNonce) setLoadError(errors.describe({ error, fallback: t("Couldn't load cookie consent.") })); });
    // Leaving (or loading another port) saves what is still waiting; a conflict has already stopped it.
    return () => { alive = false; closing.current = autosave.current?.close() ?? null; };
  }, [port, loadNonce]); // Reload restarts the load; t/errors/delay/timers must not reset a draft.
}

function useConsentEditorState(
  { t, errors, delayMs, timers, onLeaveSaveFailed }:
    Pick<Parameters<typeof useConsentPage>[0], "t" | "errors"> &
    Pick<NonNullable<Parameters<typeof useConsentPage>[1]>, "delayMs" | "timers"> & { onLeaveSaveFailed: ConsentLeaveSaveFailed }
) {
  const [loadNonce, setLoadNonce] = useState(0);
  const [snapshot, setSnapshot] = useState<ConsentSettingsSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [value, setValue] = useState<ConsentSettingsView | null>(null);
  const [heads, setHeads] = useState<Heads>({ draftId: null, publishedId: null });
  const [problems, setProblems] = useState<ConsentFieldProblem[]>([]);
  const [saveState, setSaveState] = useState<ConsentSaveState>('idle');
  const [settled, setSettled] = useState(true);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [liveEnabled, setLiveEnabled] = useState(false);
  const [publishedCount, setPublishedCount] = useState(0);
  const valueRef = useRef<ConsentSettingsView | null>(null);
  const autosave = useRef<ConsentAutosave | null>(null);
  const currentLoadNonce = useRef(loadNonce);
  currentLoadNonce.current = loadNonce;
  const loadInputs = useRef({ t, errors, delayMs, timers, onLeaveSaveFailed });
  loadInputs.current = { t, errors, delayMs, timers, onLeaveSaveFailed };
  return {
    loadNonce, setLoadNonce, snapshot, setSnapshot, loadError, setLoadError, value, setValue, heads, setHeads, problems, setProblems, saveState, setSaveState,
    settled, setSettled, saveError, setSaveError, publishing, setPublishing, publishError, setPublishError, liveEnabled, setLiveEnabled, publishedCount,
    setPublishedCount, valueRef, autosave, currentLoadNonce, loadInputs,
  };
}

/** The admin's unsaved-changes guard on this autosaving page. Closing or reloading the tab asks while
 * anything is unsaved. A link inside the admin asks only when the last save was refused: otherwise
 * leaving finishes the save by itself. */
export function useConsentLeaveGuard(
  { page, t, useDirtyGuard }: { page: Pick<ConsentPageController, 'unsaved' | 'saveState' | 'discardRefused'>; t: Translate; useDirtyGuard: AdminKitHooks['useDirtyGuard'] },
  { host = window }: { host?: Window } = {},
): void {
  const { confirmLeave } = useDirtyGuard({ current: page.unsaved === true, original: false }, { translate: t, host });
  const refused = page.saveState === 'error' || page.saveState === 'conflict';
  const discardRefused = useRef(page.discardRefused);
  discardRefused.current = page.discardRefused;
  useLayoutEffect(() => {
    if (!refused) return undefined;
    const onBefore = (event: BeforeLinkNavigationEvent) => {
      // Another tab of this screen keeps the page and its edits, so there is nothing to leave.
      if (event.samePath) return;
      if (confirmLeave()) discardRefused.current?.();
      else event.preventDefault();
    };
    host.addEventListener(BEFORE_LINK_NAVIGATION_EVENT, onBefore);
    return () => host.removeEventListener(BEFORE_LINK_NAVIGATION_EVENT, onBefore);
  }, [confirmLeave, host, refused]);
}

/** The consent engine's scale that fits a desktop-width page into a pane `paneWidth` wide. */
export type ConsentPreviewScale = (required: { paneWidth: number }) => number;

export interface ConsentPreviewState {
  html: string | null;
  warnings: ConsentFieldProblem[];
  error: string | null;
}

/** The real renderer's gated page for the current (unsaved) settings, debounced; a response that
 * arrives after a newer request was sent is dropped. CSS warnings travel with the preview, never
 * into the saved draft's publish blockers. @complexity O(1) requests per settle. */
export function useConsentPreview({ port, config, t, errors }: { port: ConsentRevisionsPort; config: ConsentSettingsView | null; t: Translate; errors: ConsentErrors }, { delayMs = 500 }: { delayMs?: number } = {}): ConsentPreviewState {
  const [state, setState] = useState<ConsentPreviewState>({ html: null, warnings: [], error: null });
  const sequence = useRef(0);
  const translator = useRef({ t, errors });
  translator.current = { t, errors };
  useEffect(() => {
    if (!config) return undefined;
    const { t, errors } = translator.current;
    sequence.current += 1;
    const ticket = sequence.current;
    const timer = setTimeout(() => {
      port.preview({ config }).then(
        result => { if (ticket === sequence.current) setState({ html: result.html, warnings: result.warnings ?? [], error: null }); },
        error => {
          if (ticket !== sequence.current) return;
          const message = errors.describe({ error, fallback: t("Couldn't render the preview.") });
          setState(current => ({ ...current, error: message }));
        },
      );
    }, delayMs);
    return () => clearTimeout(timer);
  }, [port, config, delayMs]); // Translation and error-reader changes do not restart the pending preview.
  return state;
}

/** Tracks the preview pane's width as the scale that fits a desktop-width page into it, so the
 * Desktop preview shows the banner's desktop layout. Without ResizeObserver (tests) it stays 1.
 * `previewScale` is the consent engine's fit rule, supplied by the host.
 * @complexity O(1) per resize. */
export function useConsentPreviewScale({ previewScale }: { previewScale: ConsentPreviewScale }, _optional = {}): { ref: (node: HTMLElement | null) => void; scale: number } {
  const [scale, setScale] = useState(1);
  const observer = useRef<ResizeObserver | null>(null);
  const fit = useRef(previewScale);
  fit.current = previewScale;
  const ref = useCallback((node: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!node || typeof ResizeObserver === 'undefined') return;
    observer.current = new ResizeObserver(entries => setScale(fit.current({ paneWidth: entries[0]?.contentRect.width ?? 0 })));
    observer.current.observe(node);
  }, []);
  return { ref, scale };
}

/** Readiness for Overview: the server checks the draft (else the live settings) as if it were on.
 * Reloads whenever `refresh` changes. */
export function useConsentReadiness({ port, refresh, t, errors }: { port: ConsentRevisionsPort; refresh: string; t: Translate; errors: ConsentErrors }, _optional = {}): { readiness: ConsentReadiness | null; error: string | null; reload?: (() => unknown) | undefined } {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ readiness: ConsentReadiness | null; error: string | null }>({ readiness: null, error: null });
  const translator = useRef({ t, errors });
  translator.current = { t, errors };
  const currentRefresh = useRef(refresh);
  currentRefresh.current = refresh;
  useEffect(() => {
    const { t, errors } = translator.current;
    let alive = true;
    port.readiness({}).then(
      readiness => { if (alive && currentRefresh.current === refresh) setState({ readiness, error: null }); },
      error => { if (alive && currentRefresh.current === refresh) setState({ readiness: null, error: errors.describe({ error, fallback: t("Couldn't check readiness.") }) }); },
    );
    return () => { alive = false; };
  }, [port, refresh, attempt]); // Refresh or Try again triggers the read; translation and error-reader changes must not restart it.
  return { ...state, reload: () => setAttempt(count => count + 1) };
}
