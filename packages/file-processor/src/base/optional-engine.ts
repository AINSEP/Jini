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
  if (cause instanceof Error && 'code' in cause && ['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'].includes(String(cause.code))) {
    const specifier = /^Cannot find (?:package|module) '([^']+)'/u.exec(cause.message)?.[1];
    const missing = packages.find(name => specifier === name || specifier?.startsWith(`${name}/`));
    if (missing) throw new MissingDocumentEngineError(missing, cause);
  }
  throw cause;
}

export function loadEngine<T>(load: () => Promise<T>, ...packages: string[]): Promise<T> {
  return load().catch(cause => reportMissingEngine(cause, packages));
}
