import { useState } from 'react';
import type { SeoEntrySectionController } from '../../models.js';
export type { SeoEntrySectionController } from '../../models.js';
export function useSeoEntrySection(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): SeoEntrySectionController {
  const [entryId, setEntryId] = useState('');
  return { entryId, setEntryId };
}
