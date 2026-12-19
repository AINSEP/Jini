type Measure = (text: string, fontFamily: string | undefined) => number;

let metrics: Promise<Measure | undefined> | undefined;

export function standardPdfTextMetrics(): Promise<Measure | undefined> {
  // Hosts that only install the text reader can still use layout without the optional metrics provider.
  return metrics ??= import('pdf-lib').then(({ StandardFontEmbedder, StandardFonts }) => {
    type FontName = Parameters<typeof StandardFontEmbedder.for>[0];
    const families = new Map([
      ['sans-serif', StandardFonts.Helvetica], ['serif', StandardFonts.TimesRoman], ['monospace', StandardFonts.Courier],
    ].map(([family, font]) => [family, StandardFontEmbedder.for(font as unknown as FontName)] as const));
    return (text: string, family?: string) => (families.get(family ?? '') ?? families.get('sans-serif')!).widthOfTextAtSize(text, 1);
  }).catch(() => undefined);
}
