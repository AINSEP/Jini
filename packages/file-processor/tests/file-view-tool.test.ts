import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import { expect, it, vi } from 'vitest';
import { buildFileViewTool } from '../src/read/pdf-raster.js';

const context = {
  executionId: 'call',
  principal: { id: 'owner' },
  run: { id: 'run' },
  signal: new AbortController().signal,
};

function toolFor(bytes?: Uint8Array) {
  const readAuthorizedFile = vi.fn(async ({ fileId }: { fileId: string }) => fileId === 'visible' ? bytes : undefined);
  const tool = buildFileViewTool({ policy: { authorize: () => 'allow' }, readAuthorizedFile });
  return { tool, readAuthorizedFile };
}

it('reads only through the workspace resolver and returns one typed image block', async () => {
  const image = await createCanvas(8, 9).encode('png');
  const { tool, readAuthorizedFile } = toolFor(image);
  const result = await tool.handler({ ...context, input: { fileId: 'visible' } });
  expect(result).toEqual({ content: [{ type: 'image', mimeType: 'image/png', data: image.toString('base64') }] });
  expect(readAuthorizedFile).toHaveBeenCalledExactlyOnceWith({
    fileId: 'visible', principal: context.principal, run: context.run, maxBytes: 16 * 1024 * 1024,
  }, { signal: context.signal });
  expect(await tool.handler({ ...context, input: { fileId: 'foreign' } })).toEqual({
    isError: true, content: [{ type: 'text', text: 'This file is unavailable.' }],
  });
  await expect(tool.handler({ ...context, input: { fileId: 'visible', workspaceId: 'foreign' } })).rejects.toThrow('Pass only');
  expect(readAuthorizedFile).toHaveBeenCalledTimes(2);
});

it('rasterizes the selected page and refuses a page past the end', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 80]);
  pdf.addPage([80, 200]);
  const { tool } = toolFor(await pdf.save());
  const first = await tool.handler({ ...context, input: { fileId: 'visible' } });
  const second = await tool.handler({ ...context, input: { fileId: 'visible', page: 2 } });
  expect(second.content).toEqual([{ type: 'image', mimeType: 'image/jpeg', data: expect.stringMatching(/^\/9j\//) }]);
  expect(second).not.toEqual(first);
  expect(await tool.handler({ ...context, input: { fileId: 'visible', page: 3 } })).toMatchObject({ isError: true });
});

it('refuses an image that would exceed the encoded limit', async () => {
  const image = await createCanvas(8, 9).encode('png');
  const oversized = Buffer.concat([image, Buffer.alloc(800_000)]);
  const { tool } = toolFor(oversized);
  expect(await tool.handler({ ...context, input: { fileId: 'visible' } })).toEqual({
    isError: true, content: [{ type: 'text', text: 'The file or rendered image exceeds the viewing limit.' }],
  });
});
