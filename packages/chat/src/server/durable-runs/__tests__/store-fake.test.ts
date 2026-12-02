import { describe, expect, it } from 'vitest';
import { unusedStoreMethods } from './store-fake.js';

describe('recovery store tripwires', () => {
  it.each(['find', 'accept', 'cancel', 'cancelPending', 'captureSession', 'clearSession', 'guardTool', 'completeTool'] as const)(
    'fails loudly if recovery calls store.%s', name => {
      expect(() => Reflect.apply(unusedStoreMethods[name], unusedStoreMethods, [{}, {}])).toThrow(
        new Error(`unexpected store.${name} call in a recovery test: recovery only loads, advances and clocks runs`),
      );
    },
  );
});
