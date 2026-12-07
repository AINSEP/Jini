import type { CanvasArtifact } from '../contracts.js';
import { exportArtifact } from './export.js';
import { id } from './input.js';

export function captureMarkup(required: Omit<Parameters<typeof exportArtifact>[0], 'format' | 'fullPage'>): Promise<CanvasArtifact> {
  id(required.input, 'screenId');
  return exportArtifact({ ...required, format: 'png', fullPage: true });
}
