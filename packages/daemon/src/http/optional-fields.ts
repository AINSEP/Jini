import { err, ok, validationError, type Result } from '@jini-ai/core/contracts/server';

export function readOptionalString({ body, key }: { readonly body: Readonly<Record<string, unknown>>; readonly key: string }, _optional: Record<string, never> = {}): Result<string | undefined> {
  const value = body[key];
  if (value === undefined || typeof value === 'string') return ok({ value });
  return err({ error: validationError({ message: `${key} must be a string when provided` }) });
}

export function readOptionalBoolean({ body, key }: { readonly body: Readonly<Record<string, unknown>>; readonly key: string }, _optional: Record<string, never> = {}): Result<boolean | undefined> {
  const value = body[key];
  if (value === undefined || typeof value === 'boolean') return ok({ value });
  return err({ error: validationError({ message: `${key} must be a boolean when provided` }) });
}
