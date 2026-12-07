// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import grapesjs from 'grapesjs';
import { prepareEditorSource, serializeEditorSource } from '../adapters/grapesjs/index.js';

const secret = 'SENTINEL_PRIVATE_N';
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

it('returns the full serialized document when a splice falls back, with fixed copy', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const html = '<p>Original</p>', plan = prepareEditorSource({ html }, {});
  if (!plan.ok) throw new Error('test source rejected');
  const editor = grapesjs.init({ headless: true, autorender: false, components: html, storageManager: false });
  try {
    editor.getWrapper()!.components().models[0]!.components('Changed');
    const output = serializeEditorSource({ editor, html, edits: new Map(), sourcePlan: plan }, { structuralChange: secret, report: createConsoleLogger({ prefix: '' }) });
    expect(output).toBe(editor.getWrapper()!.getInnerHTML());
    expect(output).toContain('Changed');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.flat().join(' ')).toContain('falling back to full re-serialization');
    expect(warn.mock.calls.flat().join(' ')).not.toContain(secret);
  } finally { await editor.destroy(); }
});
