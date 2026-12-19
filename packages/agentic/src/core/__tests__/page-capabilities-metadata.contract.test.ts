import { describe, expect, it } from 'vitest';
import { toolMetadata } from '@jini-ai/core/tool-metadata/frontend-control';
import { PAGE_CAPABILITIES } from '../index.js';

describe('PAGE_CAPABILITIES core frontend-control metadata', () => {
  it('has a metadata entry with an approval class for every page verb', () => {
    const metadata = toolMetadata as Record<string, { approval?: { class?: string } } | undefined>;
    const missing = PAGE_CAPABILITIES.filter(({ id }) => !metadata[id]?.approval?.class).map(({ id }) => id);
    expect(missing).toEqual([]);
  });

  it('classifies the five verbs that 0.7.11 left out', () => {
    expect(toolMetadata['page.scroll'].approval.class).toBe('read');
    expect(toolMetadata['page.press_key'].approval.class).toBe('edit');
    expect(toolMetadata['page.go_back'].approval.class).toBe('read');
    expect(toolMetadata['page.wait_for'].approval.class).toBe('read');
    expect(toolMetadata['page.upload_file'].approval.class).toBe('edit');
  });
});
