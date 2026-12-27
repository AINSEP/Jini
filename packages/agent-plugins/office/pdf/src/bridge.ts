import type { PdfBridge, PdfFindMatch, PdfFindResult, PdfSigningDraft, PdfSigningSuggestion } from '@jini-ai/office/pdf';

export type PdfTransport = {
  invoke<Output>(id: string, input: unknown): Promise<Output>;
  onChanged(listener: () => void): () => void;
  onViewChanged(listener: () => void): () => void;
};

async function detectSigningFields(invoke: PdfTransport['invoke'], id: string) {
  type Result = { suggestions: PdfSigningSuggestion[]; nextOffset?: number };
  let page = await invoke<Result>('pdf.detect_sign_fields', { id });
  const suggestions = [...page.suggestions];
  // Older hosts omit nextOffset and return their full available list in the first response.
  while (page.nextOffset !== undefined) {
    page = await invoke<Result>('pdf.detect_sign_fields', { id, offset: page.nextOffset });
    suggestions.push(...page.suggestions);
  }
  return suggestions;
}

export function createPdfBridge({ invoke, onChanged, onViewChanged }: PdfTransport): PdfBridge {
  return {
    open: (input) => invoke('pdf.open', input),
    find: async (input) => {
      const result = await invoke<PdfFindResult | PdfFindMatch[]>('pdf.find_text', input);
      // A plugin can still be connected to a host that returns the previous array shape.
      return Array.isArray(result) ? result : result.matches;
    },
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
      detect: ({ id }) => detectSigningFields(invoke, id),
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
