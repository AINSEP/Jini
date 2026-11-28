import { expect, it, vi } from 'vitest';
import { createFileLogger, type LogAppend } from '../logging.js';

it('BUG J-B52: a circular host message still appends a safe serialization diagnostic', () => {
  const append = vi.fn<LogAppend>();
  const logger = createFileLogger({ logPath: 'host.log' }, { echoToConsole: false, append });
  const message: Record<string, unknown> = {};
  message.self = message;

  // An untyped host can hand the logger a non-string message at runtime.
  expect(() => Reflect.apply(logger.warn, undefined, [{ message }])).not.toThrow();

  expect(append.mock.calls.map(([{ path, data, encoding }]) => {
    const { level, meta } = JSON.parse(data);
    return { path, encoding, level, meta };
  })).toEqual([{ path: 'host.log', encoding: 'utf8', level: 'warn', meta: { serializationError: 'TypeError' } }]);
});
