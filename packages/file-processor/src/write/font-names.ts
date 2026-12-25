import { defaultTreeAdapter, type DefaultTreeAdapterTypes as Ast } from 'parse5';

/** The fonts a PDF can be drawn with, by the name a style uses, and the face of each. */
export const pdfFonts = {
  Roboto: 'sans', Arial: 'sans', Verdana: 'sans', Georgia: 'serif', 'Times New Roman': 'serif', 'Courier New': 'mono', Courier: 'mono',
} as const;

/**
 * The key html-to-pdfmake asks the layout engine for. It lowercases a style, then capitalizes each word and takes
 * the spaces out, so a style must keep the spaces and the font table must not.
 */
export const pdfFontKey = (name: string): string => name.replaceAll(' ', '');

// A map, so a font named like a property every object has is not taken for one of these.
const knownPdfFonts: ReadonlyMap<string, string> = new Map(Object.keys(pdfFonts).map(name => [pdfFontKey(name).toLowerCase(), name]));

/** The names in a `font-family` value, first choice first, without their quotes. */
function names(value: string): string[] {
  return value.split(',').map(name => name.replace(/["']/gu, '').trim()).filter(Boolean);
}

/** The PDF font for the first name it has, however that name is spaced or cased, and the default font for none. */
function pdfFontName(families: readonly string[]): string {
  const known = families.map(name => knownPdfFonts.get(pdfFontKey(name).toLowerCase()));
  return known.find(name => name !== undefined) ?? 'Roboto';
}

/**
 * Writes each `font-family` below `parent` in the form its writer reads. Call it on sanitized HTML only.
 * Neither converter decodes `&quot;`, which is what a quoted name is written as in a style attribute: the Word
 * converter cuts the value at its `;`. So no quotes are left.
 */
export function rewriteFonts(parent: Ast.ParentNode, format: 'docx' | 'pdf'): void {
  const write = format === 'pdf' ? pdfFontName : (families: readonly string[]) => families.join(', ');
  for (const element of parent.childNodes.filter(defaultTreeAdapter.isElementNode)) {
    for (const attribute of element.attrs) {
      if (attribute.name !== 'style') continue;
      attribute.value = attribute.value.replace(/font-family: ([^;]*)/gu, (_all, value: string) => `font-family: ${write(names(value))}`);
    }
    rewriteFonts(element, format);
  }
}
