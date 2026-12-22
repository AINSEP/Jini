import JSZip from 'jszip';
import type PptxGenJS from 'pptxgenjs';
import { slideSize } from '../slides.js';
import type { SlideTextBox, SlideTextRun } from './text-layer.js';

// The 960x540 slide is 10 x 5.625 inches: 96 pixels to the inch, 0.75 points to the pixel.
const inches = (px: number) => px / 96;
const points = (px: number) => px * 0.75;
const generic = /^(ui-.*|system-ui|sans-serif|serif|monospace|cursive|fantasy|math|emoji|-apple-system|BlinkMacSystemFont)$/iu;

function fontFace(families: string) {
  // The PowerPoint writer does not escape font names, so characters special to XML must not reach it.
  const names = families.split(',').map((name) => name.replace(/["'<>&\\]/gu, '').trim()).filter(Boolean);
  const named = names.find((name) => !generic.test(name));
  // A stack that starts with a generic name wants the system's own font. The names after it exist on few computers.
  if (named && !generic.test(names[0]!)) return named;
  if (names.some((name) => /mono/iu.test(name))) return 'Courier New';
  return names.some((name) => /^(ui-)?serif$/iu.test(name)) ? 'Times New Roman' : 'Arial';
}

/** A little spare width, so a substituted font does not wrap early. It never crosses the slide edge. */
function widened({ x, w, align }: SlideTextBox) {
  // Justified lines fill the box, so extra width would show.
  if (align === 'justify') return { x, w };
  const slack = Math.max(4, w * 0.03);
  if (align === 'right') {
    const extra = Math.max(0, Math.min(slack, x));
    return { x: x - extra, w: w + extra };
  }
  if (align === 'center') {
    const extra = Math.max(0, Math.min(slack / 2, x, slideSize.width - x - w));
    return { x: x - extra, w: w + extra * 2 };
  }
  return { x, w: Math.max(w, Math.min(w + slack, slideSize.width - x)) };
}

function runOptions(run: SlideTextRun) {
  return {
    fontFace: fontFace(run.font), fontSize: points(run.size), bold: run.bold, italic: run.italic, color: run.color,
    ...(run.underline && { underline: { style: 'sng' as const } }),
    ...(run.alpha < 1 && { transparency: Math.round((1 - run.alpha) * 100) }),
    ...(run.spacing !== 0 && { charSpacing: points(run.spacing) }),
  };
}

// A soft break keeps the lines of one block in one paragraph. XML allows no control character except the tab.
const textRuns = (runs: SlideTextRun[]) => runs.flatMap((run) => run.text.split('\n').map((text, line) =>
  ({ text: text.replace(/(?!\t)\p{Cc}/gu, ' '), options: { ...runOptions(run), ...(line > 0 && { softBreakBefore: true }) } })));

export function addSlideText(slide: PptxGenJS.Slide, boxes: readonly SlideTextBox[]) {
  for (const box of boxes) {
    const { x, w } = widened(box);
    slide.addText(textRuns(box.runs), {
      x: inches(x), y: inches(box.y), w: inches(w), h: inches(box.h), align: box.align,
      margin: 0, fit: 'none', valign: 'top', wrap: box.wrap ?? true,
      ...(box.lineHeight !== undefined && { lineSpacing: points(box.lineHeight) }),
    });
  }
}

/** The PowerPoint writer repeats the paragraph settings before every run. The schema allows them once, at the start. */
export async function writePptx(deck: PptxGenJS) {
  const zip = await JSZip.loadAsync(await deck.write({ outputType: 'nodebuffer', compression: false }) as Buffer);
  for (const file of zip.file(/^ppt\/slides\/slide\d+\.xml$/u)) {
    const xml = await file.async('string');
    zip.file(file.name, xml.replace(/<a:p>.*?<\/a:p>/gsu, (paragraph) => {
      let seen = 0;
      return paragraph.replace(/<a:pPr\b.*?<\/a:pPr>/gsu, (settings) => seen++ ? '' : settings);
    }));
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
