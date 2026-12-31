import interact from 'interactjs';
import type { SlideBoxEdge, SlideBoxGestureHandlers, SlideBoxGestures } from './react/ports.js';

export type { SlideBoxEdge, SlideBoxGestureHandlers, SlideBoxGestures } from './react/ports.js';

type Drag = { clientX: number; clientY: number; clientX0: number; clientY0: number };

function listen(element: HTMLElement, handlers: SlideBoxGestureHandlers) {
  const edge = element.dataset.jiniResize as SlideBoxEdge | undefined;
  return interact(element).draggable({
    listeners: {
      start: () => handlers.start(),
      move: ({ clientX, clientY, clientX0, clientY0 }: Drag) => {
        if (edge) handlers.resize(edge, clientX - clientX0, clientY - clientY0);
        else handlers.move(clientX - clientX0, clientY - clientY0);
      },
      end: () => handlers.end(),
    },
  });
}

/** Moving and resizing slide boxes with interact.js. Pass it to the Slides editor as `boxGestures`. */
export const interactBoxGestures: SlideBoxGestures = (selection, handlers) => {
  const attached = [...selection.querySelectorAll<HTMLElement>('[data-jini-move], [data-jini-resize]')]
    .map((element) => listen(element, handlers));
  return { dispose: () => { for (const item of attached) item.unset(); } };
};
