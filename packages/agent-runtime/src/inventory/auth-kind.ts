export type CliAuthKind = 'subscription' | 'api-key' | 'signed-out' | 'unknown';

function claudeKind(stdout: string): CliAuthKind {
  let status: { loggedIn?: unknown; authMethod?: unknown } | null;
  try {
    status = JSON.parse(stdout);
  } catch {
    return 'unknown';
  }
  if (!status) return 'unknown';
  return claudeEvidence(status.loggedIn, status.authMethod);
}

function claudeEvidence(loggedIn: unknown, method: unknown): CliAuthKind {
  if (loggedIn === false) {
    return method === undefined || method === 'none' ? 'signed-out' : 'unknown';
  }
  if (loggedIn !== true) return 'unknown';
  if (method === 'claude.ai') return 'subscription';
  return method === 'api_key' || method === 'apiKey' ? 'api-key' : 'unknown';
}

const codexLines: ReadonlyMap<string, CliAuthKind> = new Map<string, CliAuthKind>([
  ['logged in using chatgpt', 'subscription'],
  ['logged in using an api key', 'api-key'],
  ['logged in using api key', 'api-key'],
  ['not logged in', 'signed-out'],
]);

function codexKind(output: string): CliAuthKind {
  const kinds = new Set<CliAuthKind>();
  for (const line of output.split(/\r\n?|\n/)) {
    const kind = codexLines.get(line.trim().toLowerCase());
    if (kind) kinds.add(kind);
  }
  return kinds.size === 1 ? [...kinds][0]! : 'unknown';
}

/** Classify evidence from the selected executable's existing probe, independent of configured keys. */
export function classifyCliAuth({ agentId, stdout, stderr }: {
  agentId: string; stdout: string; stderr: string;
}): CliAuthKind {
  if (stdout.length + stderr.length > 64_000) return 'unknown';
  const encoder = new TextEncoder();
  if (encoder.encode(stdout).length + encoder.encode(stderr).length > 64_000) return 'unknown';
  if (agentId === 'claude') return claudeKind(stdout);
  if (agentId === 'codex') return codexKind(stdout + '\n' + stderr);
  return 'unknown';
}
