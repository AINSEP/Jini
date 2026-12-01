import { expect, it } from 'vitest';
import { createFakeLogger } from './call-progress.fixture.js';

it('the progress logger records only warnings, preserving absent and explicit error values', () => {
  const { logger, warnings } = createFakeLogger();
  logger.info({ message: 'ordinary progress' });
  logger.error({ message: 'another channel' });
  expect(warnings).toEqual([]);
  logger.warn({ message: 'plain warning' });
  logger.warn({ message: 'explicit null' }, { error: null });
  const error = new Error('transport closed');
  logger.warn({ message: 'transport warning' }, { error });
  expect(warnings).toEqual([
    { message: 'plain warning' }, { message: 'explicit null', error: null }, { message: 'transport warning', error },
  ]);
  expect(createFakeLogger().warnings).toEqual([]);
});
