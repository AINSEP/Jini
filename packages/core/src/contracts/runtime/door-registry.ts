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

function validPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
}

function validToken(token: unknown): token is string {
  return typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
}

function validPid(pid: unknown): pid is number {
  return typeof pid === 'number' && Number.isInteger(pid) && pid > 0;
}

export function readDoorCapability(value: unknown, alive: (pid: number) => boolean): { url: string; token: string } {
  const record = value as Record<string, unknown> | null;
  if (!record || record.host !== '127.0.0.1' || !validPort(record.port) ||
      record.url !== `http://127.0.0.1:${record.port}/mcp` || !validToken(record.token) || typeof record.startedAt !== 'string' || !record.startedAt ||
      !validPid(record.pid) || !alive(record.pid)) {
    throw new Error('No live agent door');
  }
  return { url: record.url, token: record.token };
}
