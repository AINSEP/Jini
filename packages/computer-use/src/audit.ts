import type { ComputerImage, ComputerUseAudit } from './contracts.js';

/** Synchronous on purpose: a row exists before any check runs, and its status is durable before input is sent. */
export interface ComputerAuditPort {
  start(operation: string, app: string): string;
  finish(id: string, status: string, thumbnail: string | null): void;
  recent(): ComputerUseAudit[];
}

export function validateComputerImage(image: ComputerImage, limit: number) {
  if (!['image/png', 'image/jpeg'].includes(image.mimeType) || image.data.length > limit ||
      !/^[A-Za-z0-9+/]+={0,2}$/u.test(image.data)) throw new Error('The window screenshot could not be recorded.');
  return image;
}

export function computerThumbnail(image: ComputerImage) {
  validateComputerImage(image, 120_000);
  return `data:${image.mimeType};base64,${image.data}`;
}
