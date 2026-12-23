/** @file Reads an error that may come from another window, such as a frame's. There it is an `Error`;
 * here it is not one, so anything that asks `instanceof Error` would lose what it says. */

/** A property of a thrown value. A getter that throws reads as absent. */
export function errorProperty(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  try { return Reflect.get(value, key); } catch { return undefined; }
}

/** The value as a local `Error` with its name, message, stack, code, cause and grouped errors. A local
 * `Error`, or a value with no name and message, is returned as it is. */
export function localError(value: unknown): unknown {
  if (value instanceof Error) return value;
  const name = errorProperty(value, 'name');
  const message = errorProperty(value, 'message');
  if (typeof name !== 'string' || typeof message !== 'string') return value;
  const local = new Error(message);
  local.name = name;
  const stack = errorProperty(value, 'stack');
  if (typeof stack === 'string') local.stack = stack;
  else delete local.stack;
  // Causes stay the other window's own objects: whatever reads them does so by property.
  for (const key of ['code', 'cause', 'errors']) {
    const found = errorProperty(value, key);
    if (found !== undefined) Object.assign(local, { [key]: found });
  }
  return local;
}
