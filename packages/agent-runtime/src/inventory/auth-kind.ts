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

type StoredCredentialMatcher = (line: string) => boolean;

// Compiled separately so the inventory subpath stays usable outside Node.
const sgr = new RegExp(String.fromCharCode(27) + '\\[[0-?]*[ -/]*[@-~]', 'g');

function listedCredentialKind(output: string, matches: StoredCredentialMatcher): CliAuthKind {
  let foundSection = false;
  let insideCredentials = false;
  for (const line of output.replace(sgr, '').split(/\r\n?|\n/)) {
    const heading = /^\s*[^\w\s]*\s*(Credentials|Environment)\b/i.exec(line);
    // Only the stored-credential section can prove local sign-in.
    if (heading) {
      insideCredentials = heading[1]!.toLowerCase() === 'credentials';
      foundSection ||= insideCredentials;
      continue;
    }
    // Other boxes and plain section headings terminate the stored listing.
    if (/^\s*[┌└]|^[A-Za-z]/.test(line)) insideCredentials = false;
    if (insideCredentials && matches(line)) return 'subscription';
  }
  return foundSection ? 'signed-out' : 'unknown';
}

/** Classify evidence from the selected executable's existing probe, independent of configured keys. */
export function classifyCliAuth({ agentId, stdout, stderr }: {
  agentId: string; stdout: string; stderr: string;
}, { storedCredentialMatches }: { storedCredentialMatches?: StoredCredentialMatcher } = {}): CliAuthKind {
  if (stdout.length + stderr.length > 64_000) return 'unknown';
  const encoder = new TextEncoder();
  if (encoder.encode(stdout).length + encoder.encode(stderr).length > 64_000) return 'unknown';
  // A supplied matcher selects stored-list evidence and models stderr as diagnostic output.
  if (storedCredentialMatches) return listedCredentialKind(stdout, storedCredentialMatches);
  if (agentId === 'claude') return claudeKind(stdout);
  if (agentId === 'codex') return codexKind(stdout + '\n' + stderr);
  return 'unknown';
}
