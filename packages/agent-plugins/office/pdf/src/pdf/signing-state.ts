import type { DocumentsUi } from '../ports.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PdfSignatureAppearance, PdfSigningField, PdfValue } from '@jini-ai/office/pdf';
import type { PdfBridge } from '@jini-ai/office/pdf';
import type { PdfSigningChange, PdfSigningDraft } from '@jini-ai/office/pdf';


type SigningState = Awaited<ReturnType<PdfBridge['signing']['state']>>;

export function signingError(error: unknown) {
  if (error instanceof Error) return error.message.replace(/^Error invoking remote method '[^']+': Error: /u, '');
  return 'The PDF signing operation failed.';
}

function useSigningOperation() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const run = async <T,>(work: () => Promise<T>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try { return await work(); }
    catch (error) { setError(signingError(error)); }
    finally { pending.current = false; setBusy(false); }
  };
  return { busy, error, setError, run };
}

function useSigningSnapshot(bridge: PdfBridge, id: string, enabled: boolean, setError: (message: string) => void) {
  const [state, setState] = useState<SigningState>();
  const latest = useRef<SigningState | undefined>(undefined);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const incoming = await bridge.signing.state({ id });
      if (generation.current !== request) return;
      if (latest.current && latest.current.draft.revision > incoming.draft.revision) return;
      latest.current = incoming;
      setState(incoming);
    } catch (error) {
      if (generation.current === request) setError(signingError(error));
    }
  }, [bridge, id, setError]);
  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const unsubscribe = bridge.onChanged({ listener: () => void refresh() });
    return () => { generation.current++; unsubscribe(); };
  }, [bridge, enabled, refresh]);
  return { state, latest, refresh, setState };
}

export function useSigningState(ui: DocumentsUi, bridge: PdfBridge, id: string, enabled: boolean) {
  const { invoke } = ui;
  const { busy, error, setError, run } = useSigningOperation();
  const { state, latest, refresh, setState } = useSigningSnapshot(bridge, id, enabled, setError);
  const revise = async (operation: (revision: number) => Promise<PdfSigningDraft>, expected?: number) => run(async () => {
    const previous = latest.current;
    if (!previous) throw new Error('The signing draft is still loading.');
    try {
      const draft = await operation(expected ?? previous.draft.revision);
      const current = latest.current;
      if (current && current.draft.revision <= draft.revision) {
        latest.current = { ...current, draft };
        setState(latest.current);
      }
      return draft;
    } catch (error) { void refresh(); throw error; }
  });
  return {
    state, busy, error, clearError: () => setError(''), refresh,
    detect: () => run(() => bridge.signing.detect({ id })),
    update: (change: PdfSigningChange, expected?: number) => revise((revision) => invoke('pdf.signingEdit', { id, revision, change }), expected),
    restore: (fieldId: string) => revise(async () => {
      await invoke('pdf.undo_remove_field', { id, fieldId });
      return (await bridge.signing.state({ id })).draft;
    }),
    finish: (values: Readonly<Record<string, PdfValue>>, includeCertificate: boolean) => revise(async (revision) => {
      await invoke('pdf.finish_signing', { id, revision, values, includeCertificate });
      return (await bridge.signing.state({ id })).draft;
    }),
    adopt: (appearance: PdfSignatureAppearance | null) => run(async () => {
      await invoke('pdf.signingAdopt', { appearance });
      await refresh();
      return true;
    }),
    download: (copyId: string) => run(async () => {
      const result = await invoke('pdf.export', { id: copyId });
      if (result.kind !== 'ok') throw new Error(result.message);
      return result.value.saved;
    }),
  };
}

export function pendingForSigner(fields: PdfSigningField[], signer: string) {
  return fields.filter((field) => !field.value && field.signer === signer.trim())
    .sort((a, b) => Number(b.required) - Number(a.required) || a.page - b.page || a.y - b.y || a.x - b.x);
}
