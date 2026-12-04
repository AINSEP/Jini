import { createRoot } from 'react-dom/client';
import { TooltipLayer } from '@jini-ai/ui';

createRoot(document.getElementById('root')!).render(
  <>
    <button type="button" title="More information" data-testid="title-control">
      <svg aria-hidden="true" width="16" height="16"><title>Decorative icon</title><circle cx="8" cy="8" r="6" /></svg>
    </button>
    <button type="button">Next control</button>
    <TooltipLayer includeTitleAttributes />
  </>,
);
