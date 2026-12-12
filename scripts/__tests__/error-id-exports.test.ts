import { expect, it } from 'vitest';
import { UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/error-id';
import { UNAVAILABLE_ERROR_ID as reporterFallback } from '@jini-ai/core/errors/reporter';

it('exposes the same fallback ID through the lightweight IPC and reporter entry points', () => {
  expect(UNAVAILABLE_ERROR_ID).toMatch(/^ERR(?:-0000){4}$/);
  expect(reporterFallback).toBe(UNAVAILABLE_ERROR_ID);
});
