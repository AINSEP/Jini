/** Preserve filesystem adapter errors verbatim; coercing codes changes injected failure outcomes. */
export const partitionErrorCode = ({ error }: { error: unknown }) => (error as NodeJS.ErrnoException)?.code;
export const describePartitionError = ({ error }: { error: unknown }) => String(partitionErrorCode({ error }) ?? (error instanceof Error ? error.message : error));
