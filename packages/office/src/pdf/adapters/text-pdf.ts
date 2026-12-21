import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, type PDFFont } from 'pdf-lib';

const require = createRequire(import.meta.url);
const fontSize = 11;

function wrapWord(word: string, font: PDFFont, draw: (line: string) => void) {
  let line = '';
  for (const char of word) {
    if (font.widthOfTextAtSize(line + char, fontSize) > 516) { draw(line); line = ''; }
    line += char;
  }
  return line;
}

function drawParagraph(paragraph: string, font: PDFFont, draw: (line: string) => void) {
  let line = '';
  for (const word of paragraph.split(/\s+/u)) {
    const next = line ? line + ' ' + word : word;
    if (font.widthOfTextAtSize(next, fontSize) <= 516) { line = next; continue; }
    if (line) draw(line);
    line = wrapWord(word, font, draw);
  }
  draw(line);
}

export async function createTextPdf(text: string) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(await readFile(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf')), { subset: true });
  let page = doc.addPage([612, 792]);
  let y = 744;
  const draw = (line: string) => {
    if (y < 48) { page = doc.addPage([612, 792]); y = 744; }
    if (line) page.drawText(line, { x: 48, y, font, size: fontSize });
    y -= 16;
  };
  for (const paragraph of text.split(/\r?\n/u)) drawParagraph(paragraph, font, draw);
  return doc.save();
}
