const limits = {
  maxBytes: { env: 'TABLES_MAX_BYTES', default: 2 * 1024 * 1024, max: 4 * 1024 * 1024 },
  maxRows: { env: 'TABLES_MAX_ROWS', default: 20_000, max: 50_000 },
  outputRows: { env: 'TABLES_MAX_OUTPUT_ROWS', default: 100, max: 500 },
} as const;

function readLimit({ env, default: fallback, max }: typeof limits[keyof typeof limits]): number {
  const raw = process.env[env];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  // The host attachment ceiling and bounded working set also apply to operator configuration.
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new RangeError(`${env} must be an integer between 1 and ${max}.`);
  }
  return value;
}

export function readLimits() {
  return {
    maxBytes: readLimit(limits.maxBytes),
    maxRows: readLimit(limits.maxRows),
    outputRows: readLimit(limits.outputRows),
    maxColumns: 128,
    maxColumnChars: 256,
    maxOutputBytes: 256 * 1024,
  };
}

export type Limits = ReturnType<typeof readLimits>;
