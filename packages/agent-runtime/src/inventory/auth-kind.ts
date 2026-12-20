export type CliAuthKind = 'subscription' | 'api-key' | 'signed-out' | 'unknown';

function claudeKind(stdout: string, subscriptionOnly: boolean): CliAuthKind {
  let status: { loggedIn?: unknown; authMethod?: unknown } | null;
  try {
    status = JSON.parse(stdout);
  } catch {
    return 'unknown';
  }
  if (!status) return 'unknown';
  const { loggedIn, authMethod } = status;
  // Account-only callers treat any well-formed result without a subscription as signed out.
  if (subscriptionOnly) return subscriptionFromStatus(loggedIn, authMethod);
  return claudeEvidence(loggedIn, authMethod);
}

function subscriptionFromStatus(loggedIn: unknown, method: unknown): CliAuthKind {
  if (typeof loggedIn !== 'boolean' || (method !== undefined && typeof method !== 'string')) return 'unknown';
  return claudeEvidence(loggedIn, method) === 'subscription' ? 'subscription' : 'signed-out';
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

function subscriptionFromLines(output: string): CliAuthKind {
  const text = output.toLowerCase();
  let result: CliAuthKind = 'unknown';
  for (const [phrase, kind] of codexLines) {
    if (!text.includes(phrase)) continue;
    // An explicit account status takes precedence over API-key reminders in surrounding output.
    if (kind === 'subscription') return kind;
    result = 'signed-out';
  }
  return result;
}

type StoredCredentialMatcher = (line: string) => boolean;

// Compiled separately so the inventory subpath stays usable outside Node.
const sgr = new RegExp(String.fromCharCode(27) + '\\[[0-?]*[ -/]*[@-~]', 'g');

function listedCredentialKind(output: string, matches: StoredCredentialMatcher): CliAuthKind {
  let foundSection = false;
  let insideCredentials = false;
  for (const line of output.replace(sgr, '').split(/\r\n?|\n/)) {
    const title = line.trimStart().replace(/^[^\w\s]+\s*/, '');
    const heading = /^(Credentials|Environment)\b/i.exec(title);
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
}, { storedCredentialMatches, subscriptionOnly = false, probeMode }: {
  storedCredentialMatches?: StoredCredentialMatcher;
  subscriptionOnly?: boolean;
  probeMode?: 'subscription';
} = {}): CliAuthKind {
  // Dedicated subscription probes cap each independently captured stream.
  if (probeMode === 'subscription') return classifySubscriptionProbe({ agentId, stdout, stderr }, storedCredentialMatches);
  if (stdout.length + stderr.length > 64_000) return 'unknown';
  const encoder = new TextEncoder();
  if (encoder.encode(stdout).length + encoder.encode(stderr).length > 64_000) return 'unknown';
  // A supplied matcher selects stored-list evidence and models stderr as diagnostic output.
  if (storedCredentialMatches) return listedCredentialKind(stdout, storedCredentialMatches);
  if (agentId === 'claude') return claudeKind(stdout, subscriptionOnly);
  if (agentId === 'codex') return textAuthKind(stdout + '\n' + stderr, subscriptionOnly);
  return 'unknown';
}

function classifySubscriptionProbe({ agentId, stdout, stderr }: {
  agentId: string; stdout: string; stderr: string;
}, storedCredentialMatches?: StoredCredentialMatcher): CliAuthKind {
  if (!withinProbeLimit(stdout) || !withinProbeLimit(stderr)) return 'unknown';
  const output = stdout + '\n' + stderr;
  if (storedCredentialMatches) return listedCredentialKind(output, storedCredentialMatches);
  // JSON status is a complete document. A diagnostic on the other stream must not break parsing.
  if (agentId === 'claude') {
    const status = claudeKind(stdout, true);
    return status === 'unknown' ? claudeKind(stderr, true) : status;
  }
  return agentId === 'codex' ? subscriptionFromLines(output) : 'unknown';
}

function withinProbeLimit(output: string): boolean {
  return output.length <= 64_000 && new TextEncoder().encode(output).length <= 64_000;
}

function textAuthKind(output: string, subscriptionOnly: boolean): CliAuthKind {
  // Preserve strict whole-line classification for callers that distinguish auth mechanisms.
  return subscriptionOnly ? subscriptionFromLines(output) : codexKind(output);
}
