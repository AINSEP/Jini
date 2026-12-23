import { CommandRefusal } from './command.js';
import { avoidPrintedText } from '../index.js';
import type { PdfSigningService } from '../core/pdf-signing-service.js';
import type { z } from 'zod';
import type { placedBlank } from './signing-schemas.js';

/** The printed text beside a blank, to judge a field that was placed without a label. Empty when nothing names the blank. */
export function blankCaption(signing: Pick<PdfSigningService, 'blank'>, id: string, blankId: string) {
  return signing.blank(id, blankId)?.caption ?? '';
}

/** A date box keeps the printed words beside it, so signing can later tell "Date signed" from any other date. */
function printedDateLabel(kind: string, caption: string | undefined) {
  return kind === 'date' ? caption?.trim().slice(0, 120) : undefined;
}

export function resolveBlank(signing: Pick<PdfSigningService, 'blank'>, id: string, { blankId, value, ...properties }: z.output<typeof placedBlank>) {
  const blank = signing.blank(id, blankId);
  if (!blank) throw new CommandRefusal('INPUT', 'placements.blankId is unavailable for this PDF. Read pdf.find_text again and use a returned blankId.');
  if (properties.dateFormat && properties.kind !== 'date') throw new CommandRefusal('INPUT', 'Only a date placement can specify dateFormat.');
  const caption = blankCaption(signing, id, blankId);
  const label = properties.label ?? printedDateLabel(properties.kind, caption);
  // Stored with the field, so a later value is judged by the printed words too and not only by the name given here.
  const named = { ...properties, ...(label && { label }), ...(caption && { caption }) };
  if (blank.checkbox) {
    // The printed box is itself printed content, so there is nothing to move away from.
    if (properties.kind !== 'checkbox') throw new CommandRefusal('INPUT', 'This blankId is a printed checkbox. Use kind checkbox with value true.');
    return { ...named, ...blank.position, initialValue: value };
  }
  const rect = avoidPrintedText({ rect: blank.position, kind: properties.kind, page: blank.page, onBlank: true });
  if (!rect) throw new CommandRefusal('INPUT', 'This blank does not have enough clear writing space. Use pdf.find_text to choose another location.');
  return { ...named, ...blank.position, ...rect, initialValue: value };
}
