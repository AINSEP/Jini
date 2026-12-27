import { pdfSignatureFonts, pdfSigningDateFormats, pdfSigningKinds } from '../index.js';
import { z } from 'zod';
import { maxSignatureImageLength, maxSigningFields } from '../workspace.js';
import { pdfFileInput, pdfValues } from './schemas.js';

const clean = (limit: number) => z.string().trim().min(1).max(limit).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u);
export const signerName = clean(120);
const fieldId = z.uuid();
const page = z.number().int().positive();
const kind = z.enum(pdfSigningKinds);
const fraction = z.number().min(0).max(1);
const fieldProperties = z.strictObject({
  page, kind, signer: z.union([signerName, z.literal('')]), required: z.boolean(),
  label: clean(120).optional(), dateFormat: z.enum(pdfSigningDateFormats).optional(),
  x: fraction, y: fraction, width: fraction.refine((value) => value >= 0.01), height: fraction.refine((value) => value >= 0.01),
});
export const signingField = fieldProperties.refine(({ kind, signer }) => signer || kind === 'signature' || kind === 'initials',
  'Set a signer for this field.').refine(({ x, y, width, height }) => x + width <= 1.000001 && y + height <= 1.000001, 'The signing field must fit on the page.')
  .refine(({ kind, dateFormat }) => kind === 'date' || !dateFormat, 'Only Date fields have a date format.');

const image = z.strictObject({
  kind: z.literal('image'),
  png: z.string().min(32).max(maxSignatureImageLength).regex(/^[A-Za-z0-9+/]+={0,2}$/u),
});
export const appearance = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('type'), name: signerName, initials: clean(20), font: z.enum(pdfSignatureFonts) }),
  z.strictObject({ kind: z.enum(['draw', 'upload']), name: signerName, signature: image, initials: image }),
]);
const blankField = z.strictObject({ blankId: z.string().regex(/^blank-[a-f0-9]{20}$/u), kind, signer: z.union([signerName, z.literal('')]).default(''),
  label: clean(120).optional(), required: z.boolean().default(true), dateFormat: z.enum(pdfSigningDateFormats).optional() });
export const placedBlank = blankField.extend({ value: z.union([clean(300), z.boolean()]).optional() });
const placements = z.array(placedBlank).min(1).max(maxSigningFields).optional();
const certificate = z.boolean().optional().describe('Include a signing certificate page. Defaults off. The app records an audit either way.');
const addFields = z.array(signingField).min(1).max(maxSigningFields);
const revision = z.number().int().nonnegative();
export const signingTarget = pdfFileInput.extend({ revision });
const change = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), fields: addFields }),
  z.strictObject({ action: z.literal('signer'), signer: signerName.nullable() }),
  z.strictObject({ action: z.literal('edit'), fieldId, field: signingField }),
  z.strictObject({ action: z.enum(['remove', 'clear']), fieldId }),
  z.strictObject({ action: z.literal('apply'), fieldId, appearance: appearance.optional(),
    text: clean(300).optional(), checked: z.boolean().optional() }),
]);

export const updateSigning = signingTarget.extend({ change });
export const adoptSignature = z.strictObject({ appearance: appearance.nullable() });
export const finishSigning = signingTarget.extend({ values: pdfValues.optional(), includeCertificate: certificate });
export const addAgentField = signingTarget.extend({ field: z.union([signingField, blankField]) });
export const addSigningFields = signingTarget.extend({ fields: z.array(z.union([signingField, blankField])).min(1).max(maxSigningFields) });
export const updateFieldTarget = signingTarget.extend({ fieldId });
export const restoreFieldTarget = pdfFileInput.extend({ fieldId });
export const editAgentField = updateFieldTarget.extend({
  changes: fieldProperties.partial().extend({ dateFormat: z.enum(pdfSigningDateFormats).nullable().optional() }).refine((changes) => Object.keys(changes).length > 0, 'Give at least one field property to update.'),
});
export const setSigner = signingTarget.extend({ signer: signerName.nullable() });
const fieldValues = z.array(z.strictObject({ fieldId, value: z.union([clean(300), z.boolean()]) })).max(maxSigningFields);
export const fillSigningFields = signingTarget.extend({ values: fieldValues.default([]), placements }).refine(({ values, placements }) => values.length > 0 || placements?.length,
  { path: ['values'], message: 'Supply at least one placed-field value or blank placement.' });
const savedMarkField = fieldId.optional().describe('Apply the saved mark only to this field. Use an unassigned field ID in a multi-signer draft only after confirming it belongs to the owner. Omit to apply batch-eligible saved marks.');
export const fillAndSign = signingTarget.extend({ values: fieldValues.default([]), placements, fieldId: savedMarkField,
  dateFieldId: fieldId.optional().describe('An existing unassigned signing-date field the owner explicitly confirmed is theirs. Include its date in values.'),
  formValues: pdfValues.optional(), formLabels: z.record(z.string().min(1).max(500), clean(120)).optional().describe('Readable labels keyed by exact form field name, used only if the PDF has no readable label.'), includeCertificate: certificate });
export const applySavedSignature = signingTarget.extend({
  fieldId: savedMarkField,
});
