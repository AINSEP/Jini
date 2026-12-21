import type { PdfSignatureFont } from './signing.js';

export const pdfSignatureFontFiles = {
  'Great Vibes': 'GreatVibes-Regular.ttf',
  Allura: 'Allura-Regular.ttf',
  Sacramento: 'Sacramento-Regular.ttf',
} as const satisfies Record<PdfSignatureFont, string>;
