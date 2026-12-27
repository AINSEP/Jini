import { expect, test } from 'vitest';
import { createPdfBridge } from '../src/bridge.js';

test('the viewer follows all signing suggestion pages and accepts hosts without a continuation', async () => {
  const first = { page: 1, kind: 'signature', label: 'Signature', source: 'text', x: 0.1, y: 0.1, width: 0.2, height: 0.05 };
  const last = { ...first, page: 2, kind: 'date', label: 'Date signed' };
  const calls: unknown[] = [];
  const bridge = createPdfBridge({
    async invoke<Output>(command: string, input: unknown) {
      expect(command).toBe('pdf.detect_sign_fields');
      calls.push(input);
      return ('offset' in (input as object) ? { suggestions: [last] } : { suggestions: [first], nextOffset: 200 }) as Output;
    },
    onChanged: () => () => {},
    onViewChanged: () => () => {},
  });
  await expect(bridge.signing.detect({ id: 'pdf' })).resolves.toEqual([first, last]);
  expect(calls).toEqual([{ id: 'pdf' }, { id: 'pdf', offset: 200 }]);
});
