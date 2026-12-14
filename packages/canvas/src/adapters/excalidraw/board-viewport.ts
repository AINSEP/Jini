import { CaptureUpdateAction } from '@excalidraw/excalidraw';
import type { BoardZoom } from '../../board/ports.js';
import type { AppState, ExcalidrawImperativeAPI } from './types.js';

/** Zoom about the visible centre without relying on keyboard focus or the mobile toolbar. */
export function zoomBoard({ api, action }: { api: ExcalidrawImperativeAPI; action: BoardZoom }): void {
  const { width, height, scrollX, scrollY, zoom } = api.getAppState();
  const requested = typeof action === 'object' ? action.to : zoom.value * (action === 'in' ? 1.25 : 0.8);
  if (!Number.isFinite(requested) || requested <= 0) return;
  const value = Math.min(30, Math.max(0.1, requested)) as AppState['zoom']['value'];
  const shift = 0.5 / value - 0.5 / zoom.value;
  api.updateScene({ appState: { zoom: { value }, scrollX: scrollX + width * shift, scrollY: scrollY + height * shift },
    captureUpdate: CaptureUpdateAction.NEVER });
}
