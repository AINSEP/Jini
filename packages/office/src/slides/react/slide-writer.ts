/** The one place a rendered slide's editors write its source, so that each keeps the others' offsets true. */
import { slideContent, type SlideContent } from '../../slides.js';

/** Which undo step a change belongs to: changes with the same place undo together, and `undefined` never does. */
export type SlideStep = { place: string | undefined };

/** Offsets into the slide's HTML, as the editable preview marked them. */
export type SourceRange = { start: number; end: number };

export type SlideWriterHost = {
  /** What the frame was drawn from, and so what its marks point into. */
  content: SlideContent;
  /** What the editor holds now, which a rewrite from elsewhere changes while the frame still shows the old text. */
  current(): SlideContent;
  /** False while an action is pending, the draft is stale, or the frame is about to be replaced. */
  canType(): boolean;
  commit(content: SlideContent, step?: SlideStep): void;
};

/** The slide as the frame has written it so far, and where each run of marked text now sits in its HTML. */
export function createSlideWriter({ content, current, canType, commit }: SlideWriterHost) {
  let written = content;
  // Besides the runs of text, this holds the start tags of the boxes, which shift in the same way.
  const ranges: SourceRange[] = [];

  const save = (next: SlideContent, step?: SlideStep) => {
    // The assistant can rewrite a slide while it is typed on, and the marks fit only the text they were drawn from.
    if (!canType() || JSON.stringify(current()) !== JSON.stringify(written)) return false;
    if (!slideContent.safeParse(next).success) return false;
    written = next;
    commit(next, step);
    return true;
  };

  /** Writes `text` over one marked range and moves every mark that follows it. */
  function replace(range: SourceRange, text: string, step?: SlideStep) {
    if (written.layout !== 'html') return false;
    const source = written.html;
    if (!save({ ...written, html: source.slice(0, range.start) + text + source.slice(range.end) }, step)) return false;
    const shift = range.start + text.length - range.end;
    for (const other of ranges) if (other.start > range.start) { other.start += shift; other.end += shift; }
    range.end += shift;
    return true;
  }

  return { ranges, save, replace, written: () => written };
}

export type SlideWriter = ReturnType<typeof createSlideWriter>;
