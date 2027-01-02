import { missingPackage } from '@jini-ai/core/optional-peer';

export class MissingDocumentEngineError extends Error {
  readonly code: `MISSING_OPTIONAL_PEER:${string}`;

  constructor(packageName: string, cause: unknown) {
    super(`Install ${packageName} to enable this file-processing feature.`, { cause });
    this.name = 'MissingDocumentEngineError';
    this.code = `MISSING_OPTIONAL_PEER:${packageName}`;
  }
}

export function reportMissingEngine(cause: unknown, packages: readonly string[]): never {
  // A peer can fail for reasons other than its absence. Preserve errors from its own dependencies.
  const missing = missingPackage({ cause, packages });
  if (missing) throw new MissingDocumentEngineError(missing, cause);
  throw cause;
}

export function loadEngine<T>(load: () => Promise<T>, ...packages: string[]): Promise<T> {
  return load().catch(cause => reportMissingEngine(cause, packages));
}
