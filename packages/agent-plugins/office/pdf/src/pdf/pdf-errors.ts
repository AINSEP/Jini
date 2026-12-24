import type { Translate } from '../ports.js';

const messages: ReadonlyMap<string, string> = new Map([
  ['INPUT', 'Check the PDF or the values you entered.'],
  ['CHANGED', 'The PDF changed. Open the latest version and try again.'],
  ['BUSY', 'Wait for the current PDF action to finish, then try again.'],
  ['UNAVAILABLE', 'The PDF is unavailable. Try opening it again.'],
  ['HUMAN_REQUIRED', 'Complete this step on the PDF signing screen.'],
  ['APPROVAL_DECLINED', 'The PDF action was declined.'],
  ['APPROVAL_CANCELLED', 'The PDF action was cancelled.'],
  ['APPROVAL_EXPIRED', 'The approval expired. Try the PDF action again.'],
]);
const plainMessages: ReadonlySet<string> = new Set([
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
  // One line: `pdfErrorText` splits the result on newlines into the message and its codes.
  const raw = typeof fields.message === 'string' ? fields.message.trim().replace(/\s*\n\s*/gu, ' ') : '';
  const [, transportCode, reason = ''] = /^(?:Error invoking remote method '[^']+': Error: )?(?:\[([A-Z_]+)\] )?(.*)$/u.exec(raw) ?? [];
  const id = [fields.errorId, fields.requestId].map(identifier).find(Boolean);
  return { code: identifier(fields.code) ?? transportCode, id, reason };
}

export function describePdfError(error: unknown, fallback: string) {
  const { code, id, reason } = errorDetails(error);
  // A coded error states its own reason; a raw exception gets a generic line.
  const own = code || plainMessages.has(reason) ? reason : '';
  const message = own || (messages.get(code ?? '') ?? fallback);
  return [message, code, id].filter(Boolean).join('\n');
}

export function pdfErrorText(value: string, t: Translate, diagnostic: (value: string) => string = t) {
  if (!value.includes('\n')) return diagnostic(value);
  const [message = '', ...details] = value.split('\n');
  return [t(message), ...details].join(' · ');
}
