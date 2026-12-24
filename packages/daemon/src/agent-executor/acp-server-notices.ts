/** Retain unresolved server refusals across subprocesses without growing with daemon uptime. */
export function createAcpServerNotices() {
  const warned = new Set<string>();
  return ({ agentId, sessionId, name, unavailable }: {
    agentId: string; sessionId: string; name: string; unavailable: boolean;
  }): boolean => {
    const key = JSON.stringify([agentId, sessionId, name]);
    if (!unavailable) {
      warned.delete(key);
      return false;
    }
    if (warned.has(key)) return false;
    if (warned.size >= 2048) warned.delete(warned.values().next().value!);
    warned.add(key);
    return true;
  };
}
