import { slideSize, type SlideContent } from '../../slides.js';
import { bindSlideTyping, type TypingRun } from './slide-typing.js';
import { createSlideWriter, type SlideStep, type SlideWriter } from './slide-writer.js';
import type { Frame } from './TypingViews.js';
import { drawing, type DrawnSlide } from './useDrawnSlide.js';

type Binding = Pick<DrawnSlide, 'shown' | 'live'> & {
  doc: Document;
  loaded: Frame;
  overlaid: boolean;
  openRun(run: TypingRun, scale: number): void;
  bindBoxes(doc: Document, writer: SlideWriter, canType: () => boolean): void;
};

/** Opens a loaded frame to typing and boxes. Returns where to type over it, if it cannot take typing itself. */
export function bindSlideFrame({ doc, loaded, shown, live, overlaid, openRun, bindBoxes }: Binding) {
  const host = {
    content: loaded.content,
    current: () => live.current.content,
    canType: () => !live.current.typing.disabled && shown.current === live.current.wanted,
    commit: (next: SlideContent, step?: SlideStep) => {
      const { deck: held, index: at } = live.current;
      shown.current = live.current.wanted = drawing(held, at, next);
      live.current.content = next;
      live.current.typing.edit(next, step);
    },
  };
  // Typing and boxes write through one writer, so that neither's change leaves the other's offsets behind.
  const writer = createSlideWriter(host);
  const targets = bindSlideTyping(doc, {
    ...host, writer,
    // CSS zoom has to reach inside the frame so it keeps its own 960px layout.
    zoomed: !overlaid && Math.abs(doc.documentElement.clientWidth - slideSize.width) <= 1,
    openRun: (run) => {
      const drawn = doc.querySelector('.jini-office-slide')?.getBoundingClientRect?.().width || slideSize.width;
      openRun(run, live.current.width / drawn);
    },
  });
  bindBoxes(doc, writer, host.canType);
  return targets;
}
