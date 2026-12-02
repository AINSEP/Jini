const IDENTIFIER = /^[A-Za-z_$][\w$]{0,63}$/;

/** A thrown value's class name, only when it is a plain identifier (never the error's message). */
export function errorClassOf({ err }: { err: unknown }, _optional: Record<string, never> = {}): string {
  const name: unknown = err instanceof Error ? err.constructor.name : undefined;
  return typeof name === "string" && IDENTIFIER.test(name) ? name : "Unknown";
}
