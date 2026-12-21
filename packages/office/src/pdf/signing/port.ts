import type { PdfSigningService } from '../core/pdf-signing-service.js';
import type { PdfSigningPort } from '../workspace.js';

/** Bind this port to a signer-facing host session. Agent signing goes through the tool approval path. */
export function createPdfSigningPort(service: PdfSigningService): PdfSigningPort {
  return {
    signingState: async ({ ref }) => service.state({ id: ref }),
    detectFields: ({ ref }) => service.detect({ id: ref }),
    editDraft: ({ ref, ...input }) => service.update({ id: ref, ...input }),
    applyBatch: async ({ ref, revision, ...batch }) => service.applyBatch({ id: ref, revision, batch }).draft,
    adoptAppearance: async (input) => { service.adopt(input); },
    finishSigning: ({ ref, ...input }) => service.finish({ id: ref, ...input }, 'user'),
  };
}
