/** Renders a byte cap the way a person would read it, for a message a user actually sees. */
export function formatByteLimit({ bytes }: { bytes: number }, _optional: Record<string, never> = {}): string {
  const megabytes = bytes / (1024 * 1024);
  return Number.isInteger(megabytes) ? `${megabytes} MB` : `${bytes} bytes`;
}

