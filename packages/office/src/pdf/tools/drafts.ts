import type { PdfResult } from '../index.js';
import type { PdfToolLibrary } from '../core/pdf-library.js';

export function filenameStem({ name }: { name: string }) {
  return name.replace(/\.pdf$/iu, '');
}

export async function saveDrafts({ library, result, names, chatId }: { library: Pick<PdfToolLibrary, 'add'>; chatId?: string | undefined; result: PdfResult<Uint8Array[]>; names: readonly string[] }) {
  if (result.kind !== 'ok') return result;
  const files = result.value.map((bytes, index) => ({ name: names[index]!, bytes }));
  return { kind: 'ok', value: { drafts: await library.add({ status: 'draft', files, link: chatId ? { kind: 'chat', targetId: chatId } : undefined }) } };
}
