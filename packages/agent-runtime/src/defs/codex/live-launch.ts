const CONFIG_FLAGS: readonly string[] = ['-c', '--disable', '--enable'];
const EXEC_ONLY_FLAGS: readonly string[] = ['--json', '--skip-git-repo-check'];
const TURN_FLAGS: readonly string[] = ['-i', '--image', '-C', '--cd'];
const CONFIG_KEYS: Readonly<Record<string, string>> = { '--sandbox': 'sandbox_mode', '--model': 'model' };

// `thread/resume` restores the thread's saved approval policy and permissions unless the request
// names them; launch `-c` flags do not count. These are the launch keys and their request fields.
const RESUME_KEYS = {
  approval_policy: { field: 'approvalPolicy', values: ['untrusted', 'on-failure', 'on-request', 'never'] },
  sandbox_mode: { field: 'sandbox', values: ['read-only', 'workspace-write', 'danger-full-access'] },
} as const;

function configValue(raw: string) {
  const value = raw.trim();
  const quote = value[0];
  return (quote === '"' || quote === "'") && value.length > 1 && value.endsWith(quote) ? value.slice(1, -1) : value;
}

/** The last launch value of each resume key, as Codex applies them. */
function lastResumeValues(args: readonly string[]) {
  const last = new Map<string, string>();
  for (let index = 0; index < args.length; index++) {
    if (args[index] !== '-c') continue;
    const setting = args[++index] ?? '';
    const separator = setting.indexOf('=');
    if (separator < 0) continue;
    last.set(setting.slice(0, separator).trim(), setting.slice(separator + 1));
  }
  return last;
}

/** The `thread/resume` fields for app-server launch arguments. Undefined when a value set by the
 * launch cannot be expressed in the request, so the thread must not be resumed through it. */
export function codexResumeOverrides({ args }: { args: readonly string[] }) {
  const last = lastResumeValues(args);
  // A table form such as `approval_policy.granular` has no string equivalent.
  if ([...last.keys()].some(key => Object.keys(RESUME_KEYS).some(name => key.startsWith(`${name}.`)))) return;
  const overrides: Record<string, string> = {};
  for (const [key, { field, values }] of Object.entries(RESUME_KEYS)) {
    const raw = last.get(key);
    if (raw === undefined) continue;
    const value = configValue(raw);
    if (!(values as readonly string[]).includes(value)) return;
    overrides[field] = value;
  }
  return overrides;
}

function appServerFlag(flag: string, value: string) {
  if (CONFIG_FLAGS.includes(flag)) return [flag, value];
  const key = CONFIG_KEYS[flag];
  return key ? ['-c', `${key}=${JSON.stringify(value)}`] : undefined;
}

function skipExecToken(flag: string, state: { awaitingResume: boolean }) {
  if (EXEC_ONLY_FLAGS.includes(flag)) return true;
  if (!state.awaitingResume || flag.startsWith('-')) return false;
  // The daemon appends developer-instruction config after the positional resume ID.
  state.awaitingResume = false;
  return true;
}

function collectOption({ flag, value, args, writable }: { flag: string; value: string; args: string[]; writable: string[] }) {
  // Attachments and cwd travel through RPC and the spawn cwd.
  if (TURN_FLAGS.includes(flag)) return true;
  if (flag === '--add-dir') { writable.push(value); return true; }
  const translated = appServerFlag(flag, value);
  // Unfamiliar exec flags retain the original invocation.
  if (!translated) return false;
  args.push(...translated);
  return true;
}

function translateExecFlags(argv: readonly string[], awaitingResume: boolean) {
  const args = ['app-server'];
  const writable: string[] = [];
  const state = { awaitingResume };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]!;
    if (skipExecToken(flag, state)) continue;
    const value = argv[index + 1];
    if (value === undefined || !collectOption({ flag, value, args, writable })) return;
    index++;
  }
  // The registry compares the effective writable roots separately because exec resume
  // omits the create-only flag. Keep the first thread's roots for the reused process.
  const roots = writable.length ? ['-c', `sandbox_workspace_write.writable_roots=${JSON.stringify(writable)}`] : [];
  return { args: [...args, ...roots], comparable: args };
}

/** Translate the exec invocation while retaining its policy and feature overrides. */
export function launchCodexAppServer({ argv }: { argv: readonly string[] }) {
  if (argv[0] !== 'exec') return;
  const resume = argv[1] === 'resume';
  const launch = translateExecFlags(argv.slice(resume ? 2 : 1), resume);
  if (launch && codexResumeOverrides({ args: launch.args })) return { ...launch, setOwner() {} };
}
