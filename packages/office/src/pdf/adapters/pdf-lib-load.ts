import { EncryptedPDFError, PDFBool, PDFDict, PDFDocument, PDFForm, PDFName, PDFSignature } from 'pdf-lib';
import { unsupported, type PdfBytes, type PdfResult, type PdfStructure } from '../index.js';
import { inspectFormWidgets } from './pdf-lib-widgets.js';

const decoder = new TextDecoder();

function readEnvelope({ bytes }: PdfBytes) {
  const header = decoder.decode(bytes.subarray(0, 1024));
  const tail = decoder.decode(bytes.subarray(Math.max(0, bytes.length - 2048)));
  const match = /startxref\s+(\d+)\s+%%EOF[\s\0]*$/u.exec(tail);
  if (!/%PDF-\d\.\d/u.test(header) || !match) return;
  return { offset: Number(match[1]) };
}

function hasEncryptionTrailer({ bytes, offset }: PdfBytes & { offset: number }) {
  const tag = decoder.decode(bytes.subarray(offset, offset + 128));
  if (/^\d+\s+\d+\s+obj\s*<</u.test(tag)) {
    const xref = decoder.decode(bytes.subarray(offset, Math.min(offset + 65536, bytes.length)));
    const dictionary = xref.split(/[\r\n]stream(?:\r\n|\r|\n)/u)[0] ?? '';
    return /\/Type\s*\/XRef\b/u.test(dictionary) && /\/Encrypt\s*(?:\d+\s+\d+\s+R\b|<<)/u.test(dictionary);
  }
  if (!/^xref\b/u.test(tag)) return false;
  const tail = decoder.decode(bytes.subarray(Math.max(offset, bytes.length - 65536)));
  const trailer = /\btrailer\s*<<([\s\S]*?)\bstartxref/u.exec(tail);
  return /\/Encrypt\s*(?:\d+\s+\d+\s+R\b|<<)/u.test(trailer?.[1] ?? '');
}

export async function loadPdf(input: PdfBytes): Promise<PdfResult<PDFDocument>> {
  const envelope = readEnvelope(input);
  if (!envelope) return unsupported({ reason: 'malformed' });
  if (hasEncryptionTrailer({ ...input, ...envelope })) return unsupported({ reason: 'encrypted' });
  try {
    const doc = await PDFDocument.load(new Uint8Array(input.bytes), { updateMetadata: false, throwOnInvalidObject: true });
    return doc.getPageCount() ? { kind: 'ok', value: doc } : unsupported({ reason: 'malformed' });
  } catch (error) {
    return unsupported({ reason: error instanceof EncryptedPDFError ? 'encrypted' : 'malformed' });
  }
}

export function documentForm({ doc }: { doc: PDFDocument }) {
  const acro = doc.catalog.getAcroForm();
  return acro ? PDFForm.of(acro, doc) : undefined;
}

function isSignature({ object }: { object: unknown }) {
  return object instanceof PDFDict && object.has(PDFName.of('ByteRange')) && object.has(PDFName.of('Contents'));
}

const usageRightsKeys = ['UR', 'UR3'].map(PDFName.of);
const permissionsKey = PDFName.of('Perms');
const xfaKey = PDFName.of('XFA');

function permissions({ doc }: { doc: PDFDocument }) {
  const dict = doc.catalog.lookup(permissionsKey);
  return dict instanceof PDFDict ? dict : undefined;
}

function hasAcroFormWidgets({ doc }: { doc: PDFDocument }) {
  if (doc.catalog.lookup(PDFName.of('NeedsRendering')) === PDFBool.True) return false;
  return doc.getPages().some(({ node }) => node.Annots()?.asArray().some((ref) => {
    const annotation = doc.context.lookup(ref);
    return annotation instanceof PDFDict && annotation.get(PDFName.of('Subtype')) === PDFName.of('Widget');
  }));
}

export function protection({ doc }: { doc: PDFDocument }) {
  const form = documentForm({ doc });
  const xfa = form?.hasXFA() ?? false;
  const perms = permissions({ doc });
  const rights = new Set(usageRightsKeys.map((key) => perms?.lookup(key)));
  const certified = perms?.has(PDFName.of('DocMDP')) ?? false;
  const signed = certified || form?.getFields().some((field) =>
    field instanceof PDFSignature && isSignature({ object: field.acroField.V() }))
    || doc.context.enumerateIndirectObjects().some(([, object]) => !rights.has(object) && isSignature({ object }));
  return { signed, xfa, acroFormFallback: xfa && hasAcroFormWidgets({ doc }) };
}

export function prepareEditableCopy({ doc, acroFormFallback }: { doc: PDFDocument; acroFormFallback: boolean }) {
  if (acroFormFallback) doc.catalog.getAcroForm()?.dict.delete(xfaKey);
  const perms = permissions({ doc });
  if (!perms) return;
  // Adobe usage-rights signatures apply to the original bytes. Remove their permissions and
  // signature objects from a derived copy. Approval and certification signatures stay protected.
  for (const key of usageRightsKeys) {
    const target = perms.lookup(key);
    const ref = target && doc.context.getObjectRef(target);
    if (ref) doc.context.delete(ref);
    perms.delete(key);
  }
  if (!perms.keys().length) doc.catalog.delete(permissionsKey);
}

function dateValue({ read }: { read: () => Date | undefined }) {
  try { return read()?.toISOString(); } catch { return undefined; }
}

export async function inspectStructure(input: PdfBytes): Promise<PdfResult<PdfStructure>> {
  const opened = await loadPdf(input);
  if (opened.kind === 'unsupported' && opened.reason === 'encrypted') {
    return { kind: 'ok', value: { pageCount: null, metadata: {}, fields: [], encrypted: true, signed: null, xfa: null } };
  }
  if (opened.kind !== 'ok') return opened;
  const doc = opened.value;
  try {
    const flags = protection({ doc });
    return { kind: 'ok', value: {
      pageCount: doc.getPageCount(), encrypted: false, ...flags,
      ...inspectFormWidgets(doc, documentForm({ doc })),
      metadata: {
        title: doc.getTitle(), author: doc.getAuthor(), subject: doc.getSubject(), keywords: doc.getKeywords(),
        creator: doc.getCreator(), producer: doc.getProducer(),
        createdAt: dateValue({ read: () => doc.getCreationDate() }),
        modifiedAt: dateValue({ read: () => doc.getModificationDate() }),
      },
    } };
  } catch {
    return unsupported({ reason: 'malformed' });
  }
}
