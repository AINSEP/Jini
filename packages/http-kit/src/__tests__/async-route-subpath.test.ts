import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('publishes asyncRoute on its own subpath', async () => {
  const subpath = await import('@jini-ai/http-kit/async-route');
  expect(Object.keys(subpath)).toEqual(['asyncRoute']);
});

it('keeps the asyncRoute module free of runtime imports, so the subpath loads nothing else', () => {
  const source = readFileSync(new URL('../async-route.ts', import.meta.url), 'utf8');
  expect(source.match(/^(?:import|export)\b[^\n]*\bfrom\b[^\n]*$/gm)).toEqual([
    "import type { NextFunction, Request, RequestHandler, Response } from 'express';",
  ]);
});
