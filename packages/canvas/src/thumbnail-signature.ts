import type { CanvasScreen, CanvasSnapshot } from './contracts.js';

/** Only render inputs govern thumbnail reuse. A move, frame resize or drawing does not change the document. */
export function thumbnailSignature({ screen, board }: { screen: CanvasScreen; board: CanvasSnapshot }): string {
  return JSON.stringify([screen.html, screen.css, screen.title, screen.viewportWidth, board.tokens]);
}
