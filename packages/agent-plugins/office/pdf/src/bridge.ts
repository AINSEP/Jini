import type { PdfBridge, PdfSigningDraft, PdfSigningSuggestion } from '@jini-ai/office/pdf';

export type PdfTransport = {
  invoke<Output>(id: string, input: unknown): Promise<Output>;
  onChanged(listener: () => void): () => void;
  onViewChanged(listener: () => void): () => void;
};

export function createPdfBridge({ invoke, onChanged, onViewChanged }: PdfTransport): PdfBridge {
  return {
    open: (input) => invoke('pdf.open', input),
    find: (input) => invoke('pdf.find_text', input),
    view: (input) => invoke('pdf.set_view', input),
    viewState: (input) => invoke('pdf.view_state', input),
    startSigning: (input) => invoke('pdf.start_signing', input),
    onViewChanged: ({ listener }) => onViewChanged(listener),
    onChanged: ({ listener }) => onChanged(listener),
    list: () => invoke('pdf.list', {}),
    import: (input) => invoke('pdf.pick', input),
    rename: (input) => invoke('pdf.rename', input),
    share: async (input) => { await invoke('pdf.share', input); },
    read: (input) => invoke('pdf.readLocal', input),
    preview: (input) => invoke('pdf.preview', input),
    save: (input) => invoke('pdf.export', input),
    loadAsset: (input) => invoke('pdf.viewerAsset', input),
    signing: {
      state: (input) => invoke('pdf.signingState', input),
      detect: async (input) => {
        const { suggestions } = await invoke<{ suggestions: PdfSigningSuggestion[] }>('pdf.detect_sign_fields', input);
        return suggestions;
      },
      update: (input) => invoke('pdf.signingEdit', input),
      adopt: async (input) => { await invoke('pdf.signingAdopt', input); },
      finish: async (input) => {
        await invoke('pdf.finish_signing', input);
        const { draft } = await invoke<{ draft: PdfSigningDraft }>('pdf.signingState', { id: input.id });
        return draft;
      },
    },
  };
}
