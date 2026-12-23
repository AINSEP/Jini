import type { DocumentsUi } from '../ports.js';
import { useCallback, useEffect, useState } from 'react';
import { initialPdfView, type PdfBridge, type PdfViewChanges, type PdfViewState } from '@jini-ai/office/pdf';
import { movedOrder } from './page-order.js';
import { signingError } from './signing-state.js';

export function usePdfView(ui: DocumentsUi, bridge: PdfBridge, id: string, signRoute: boolean) {
  const { invoke } = ui;
  const [state, setState] = useState<PdfViewState>(initialPdfView);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    let request = 0;
    const refresh = () => {
      const version = ++request;
      void ui.readPdfView(id).then((view) => {
        if (current && version === request) setState(view);
      }).catch((reason: unknown) => { if (current && version === request) setError(signingError(reason, id)); });
    };
    const stop = bridge.onViewChanged({ listener: refresh });
    refresh();
    return () => { current = false; stop(); };
  }, [bridge, id, ui]);
  useEffect(() => {
    if (signRoute) void invoke('pdf.set_view', { id, panel: 'sign' }).catch((reason: unknown) => setError(signingError(reason, id)));
  }, [id, invoke, signRoute]);
  const run = useCallback((work: () => Promise<unknown>) => {
    setError('');
    void work().catch((reason: unknown) => setError(signingError(reason, id)));
  }, []);
  const change = useCallback((changes: PdfViewChanges) => run(() => invoke('pdf.set_view', { id, ...changes })), [id, invoke, run]);
  const observePage = useCallback((page: number, pageNavigation: number) =>
    run(() => invoke('pdf.observe_page', { id, page, pageNavigation })), [id, invoke, run]);
  const rotate = useCallback((page: number) => run(() => invoke('pdf.rotate_pages', { id, pages: [page], degrees: 90 })), [id, invoke, run]);
  const move = useCallback((input: { count: number; page: number; delta: number }) => {
    const order = movedOrder(input);
    if (order) run(() => invoke('pdf.reorder_pages', { id, order }));
  }, [id, invoke, run]);
  return { state, error, change, observePage, rotate, move,
    start: () => run(() => invoke('pdf.start_signing', { id })) };
}

export type PdfView = ReturnType<typeof usePdfView>;
