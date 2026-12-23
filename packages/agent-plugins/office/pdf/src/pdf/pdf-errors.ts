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

function errorDetails(error: unknown) {
  const fields = typeof error === 'object' && error !== null ? error as Record<string, unknown> : {};
  const raw = typeof fields.message === 'string' ? fields.message : '';
  const [, transportCode, reason = ''] = /^(?:Error invoking remote method '[^']+': Error: )?(?:\[([A-Z_]+)\] )?(.*)$/u.exec(raw) ?? [];
  const id = [fields.errorId, fields.requestId, fields.id].map(identifier).find(Boolean);
  return { code: identifier(fields.code) ?? transportCode, id, reason };
}

export function describePdfError(error: unknown, fallback: string, documentId?: string) {
  const { code, id, reason } = errorDetails(error);
  const message = plainMessages.has(reason) ? reason : messages.get(code ?? '') ?? fallback;
  return [message, code, id ?? identifier(documentId)].filter(Boolean).join('\n');
}

export function pdfErrorText(value: string, t: Translate, diagnostic: (value: string) => string = t) {
  if (!value.includes('\n')) return diagnostic(value);
  const [message = '', ...details] = value.split('\n');
  return [t(message), ...details].join(' · ');
}
