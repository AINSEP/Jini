import { execAgentFile } from '../../invocation.js';

// One-shot runs speak `agy acp`. Before 1.6.0 that mode is not one this launch can rely on: 1.5.30 is the
// first release where it honours saved permission rules, so an older agy could ask for a tool the owner
// already allowed and have it refused. The floor is 1.6.2, not 1.6.0: on 1.6.0 and 1.6.1 an ACP session
// signed in with Application Default Credentials fails once its first access token expires.
const AGY_VERSION_FLOOR = [1, 6, 2] as const;

type Version = readonly [number, number, number];

/** The leading version of `agy --version` output, or null when it does not start with one. Pure, O(n). */
function parseAgyVersion({ text }: { text: string }): Version | null {
  const match = /^\s*(?:agy\s+(?:version\s+)?)?v?(\d+)\.(\d+)\.(\d+)/i.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function meetsFloor({ version }: { version: Version }): boolean {
  for (const [index, minimum] of AGY_VERSION_FLOOR.entries()) {
    if (version[index]! !== minimum) return version[index]! > minimum;
  }
  return true;
}

/** `agy --version` run now, or null when it can't be run or read. */
async function probeAgyVersion({ launchPath, env, probe }: {
  launchPath: string; env: NodeJS.ProcessEnv; probe: typeof execAgentFile;
}): Promise<Version | null> {
  try {
    const { stdout } = await probe({ command: launchPath, args: ['--version'] }, { options: { env, timeout: 5000 } });
    return parseAgyVersion({ text: String(stdout) });
  } catch {
    // An unreadable version must not block the launch; the launch then reports the CLI's own error.
    return null;
  }
}

/** Why this `agy` can't take a one-shot run, or null when it can or its version can't be read.
 * A version seen at detection is trusted only when it is new enough: a refusal is always checked again,
 * so it ends as soon as the person updates. At most one bounded subprocess.
 * @example await antigravityVersionRefusal({ launchPath: '/usr/local/bin/agy', env: process.env });
 */
export async function antigravityVersionRefusal({ launchPath, env, cliVersion }: {
  launchPath: string; env: NodeJS.ProcessEnv; cliVersion?: string | undefined;
}, { probe = execAgentFile }: { probe?: typeof execAgentFile } = {}): Promise<string | null> {
  const detected = cliVersion ? parseAgyVersion({ text: cliVersion }) : null;
  if (detected && meetsFloor({ version: detected })) return null;
  const version = await probeAgyVersion({ launchPath, env, probe });
  if (!version || meetsFloor({ version })) return null;
  return `Antigravity ${version.join('.')} is too old for this app, which needs ${AGY_VERSION_FLOOR.join('.')} or newer. `
    + 'Run `agy update`, then send your message again.';
}
