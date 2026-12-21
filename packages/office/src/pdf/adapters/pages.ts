import type { PdfFailure, PdfRange } from '../index.js';

export function invalid({ message }: { message: string }): PdfFailure {
  return { kind: 'invalid-input', message };
}

export function pageSelection({ pages, pageCount }: { pages: readonly number[]; pageCount: number }): PdfFailure | undefined {
  if (!pages.length || pages.some((page) => !Number.isInteger(page) || page < 1 || page > pageCount)) {
    return invalid({ message: `Select one or more pages between 1 and ${pageCount}.` });
  }
  if (new Set(pages).size !== pages.length) return invalid({ message: 'Page numbers must be unique.' });
}

export function validRange({ range, pageCount }: { range: PdfRange; pageCount: number }) {
  const { start, end } = range;
  return Number.isInteger(start) && Number.isInteger(end) && start >= 1 && start <= end && end <= pageCount;
}

export function allPages({ pageCount }: { pageCount: number }) {
  return Array.from({ length: pageCount }, (_, index) => index + 1);
}
