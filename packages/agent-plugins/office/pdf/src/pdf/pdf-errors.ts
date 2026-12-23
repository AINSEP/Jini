import type { Translate } from '../ports.js';

const messages = new Map([
  ['INPUT', 'Check the PDF or the values you entered.'],
  ['CHANGED', 'The PDF changed. Open the latest version and try again.'],
  ['BUSY', 'Wait for the current PDF action to finish, then try again.'],
  ['UNAVAILABLE', 'The PDF is unavailable. Try opening it again.'],
  ['HUMAN_REQUIRED', 'Complete this step on the PDF signing screen.'],
  ['APPROVAL_DECLINED', 'The PDF action was declined.'],
  ['APPROVAL_CANCELLED', 'The PDF action was cancelled.'],
  ['APPROVAL_EXPIRED', 'The approval expired. Try the PDF action again.'],
]);
const plainMessages = new Set([
  'Enter a valid calendar date, such as 2026-12-09, 12/09/2026, or Dec 9, 2026.',
  'The PDF is larger than the allowed file size.',
  'The signing draft is still loading.',
  "Only the owner's own signing date can be filled here. Leave another signer's Date signed box for them.",
]);

function identifier(value: unknown) {
  return typeof value === 'string' && /^[\w:-]{1,128}$/u.test(value) ? value : undefined;
}

export function describePdfError(error: unknown, fallback: string, documentId?: string) {
  const details = typeof error === 'object' && error !== null
    ? error as { code?: unknown; errorId?: unknown; id?: unknown; requestId?: unknown; message?: unknown }
    : undefined;
  const raw = typeof details?.message === 'string' ? details.message : '';
  const parsed = /^(?:Error invoking remote method '[^']+': Error: )?(?:\[([A-Z_]+)\] )?(.*)$/u.exec(raw);
  const code = identifier(details?.code) ?? parsed?.[1];
  const id = identifier(details?.errorId ?? details?.requestId ?? details?.id ?? documentId);
  const reason = parsed?.[2] ?? '';
  const message = plainMessages.has(reason) ? reason : messages.get(code ?? '') ?? fallback;
  return [message, code, id].filter(Boolean).join('\n');
}

export function pdfErrorText(value: string, t: Translate) {
  const [message = '', ...details] = value.split('\n');
  return [t(message), ...details].join(' · ');
}
