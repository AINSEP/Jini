type PortAttempt<T> = { ok: true; port: number; value: T } | { ok: false; lastError: unknown };

export function addressInUse(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'EADDRINUSE';
}

export function* ascendingPorts(first: number, last: number): Generator<number> {
  for (let port = first; port <= last; port++) yield port;
}

export async function tryPorts<T>({ ports, start, isPortInUse }: {
  ports: Iterable<number>;
  start: (port: number) => T | Promise<T>;
  isPortInUse: (error: unknown, port: number) => boolean;
}): Promise<PortAttempt<T>> {
  let lastError: unknown;
  for (const port of ports) {
    try {
      return { ok: true, port, value: await start(port) };
    } catch (error) {
      if (!isPortInUse(error, port)) throw error;
      lastError = error;
    }
  }
  return { ok: false, lastError };
}
