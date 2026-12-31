/**
 * A key-shaped test value, put together at run time: `start` is a bare credential start, `rest` the
 * text after it, then a filler tail. The pieces are never a credential anyone issues, and no string
 * in a test file carries a credential start with a suffix (the `no-secret-literals-in-tests` rule).
 */
export function syntheticKey({ start, rest = '', tailLength = 40 }: { start: string; rest?: string; tailLength?: number }): string {
  return start + rest + '0'.repeat(tailLength);
}
