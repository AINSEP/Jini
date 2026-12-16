/** Shared wire format and admission checks. The process entry supplies filesystem and PID probes. */
export function doorRegistryFile({ appId }: { appId: string }): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(appId)) throw new Error('Invalid door app ID');
  return appId + '.json';
}

interface FileInfo {
  uid: number;
  mode: number;
  isFile(): boolean;
  isDirectory(): boolean;
}

export function checkDoorPermissions(info: FileInfo, directory: boolean, uid: number | undefined): void {
  if (!(directory ? info.isDirectory() : info.isFile()) ||
      (uid !== undefined && (info.uid !== uid || (info.mode & 0o777) !== (directory ? 0o700 : 0o600)))) {
    throw new Error('Unsafe door registry permissions');
  }
}

export function readDoorCapability(value: unknown, alive: (pid: number) => boolean): { url: string; token: string } {
  const record = value as Record<string, unknown> | null;
  if (!record || record.host !== '127.0.0.1' || typeof record.port !== 'number' ||
      !Number.isInteger(record.port) || record.port < 1 || record.port > 65535 ||
      record.url !== `http://127.0.0.1:${record.port}/mcp` || typeof record.token !== 'string' ||
      !/^[a-f0-9]{64}$/.test(record.token) || typeof record.startedAt !== 'string' || !record.startedAt ||
      typeof record.pid !== 'number' || !Number.isInteger(record.pid) || record.pid <= 0 || !alive(record.pid)) {
    throw new Error('No live agent door');
  }
  return { url: record.url, token: record.token };
}
