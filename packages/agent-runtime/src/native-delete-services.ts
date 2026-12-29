/**
 * Deletes made through a service client rather than a file command: cloud storage, containers,
 * clusters and databases. Like the rest of the detector, only a positively recognised delete counts.
 */

/** One program call: its words after the name, and any literal text fed to its standard input. */
interface ServiceCall {
  readonly args: readonly string[];
  readonly stdin: readonly string[];
}

/** The words that are not options. `valued` lists the options that take the next word as a value. */
function operands(args: readonly string[], valued: readonly string[] = []) {
  const found: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--') return [...found, ...args.slice(index + 1)];
    if (!arg.startsWith('-')) {
      found.push(arg);
      continue;
    }
    if (valued.includes(arg)) index++;
  }
  return found;
}

function beforeTerminator(args: readonly string[]) {
  const end = args.indexOf('--');
  return end < 0 ? args : args.slice(0, end);
}

// `--dry-run=none` and `=false` are real runs, so they must not hide a delete.
const REHEARSAL = /^(?:--help|--dry-?run(?:=(?!(?:false|none|0)$).*)?)$/i;

function onlyRehearses(args: readonly string[]) {
  return beforeTerminator(args).some(arg => REHEARSAL.test(arg));
}

/** A boolean option that is present and not switched off with `=false`. */
function switchedOn(args: readonly string[], matchesOption: (arg: string) => boolean) {
  return beforeTerminator(args).some(arg => matchesOption(arg) && !/=(?:false|0)$/i.test(arg));
}

function hasShortFlag(option: string, flag: string) {
  return /^-[A-Za-z]+$/.test(option) && option.includes(flag);
}

/** Whether the operands begin with these words; `a|b` accepts either. */
function startsWith(words: readonly string[], ...expected: readonly string[]) {
  return expected.every((choice, index) => choice.split('|').includes(words[index] ?? ''));
}

const AWS_VALUED = ['--profile', '--region', '--endpoint-url', '--output', '--query', '--ca-bundle', '--color',
  '--cli-read-timeout', '--cli-connect-timeout'];

function awsDeletes({ args }: ServiceCall) {
  const words = operands(args, AWS_VALUED);
  if (startsWith(words, 's3', 'sync')) return args.includes('--delete');
  return startsWith(words, 's3', 'rm|rb') || startsWith(words, 's3api', 'delete-object|delete-objects|delete-bucket');
}

function gsutilDeletes({ args }: ServiceCall) {
  return startsWith(operands(args, ['-o', '-h', '-u', '-i']), 'rm|rb');
}

function gcloudDeletes({ args }: ServiceCall) {
  const all = operands(args, ['--project', '--account', '--configuration', '--format', '--verbosity',
    '--billing-project', '--impersonate-service-account']);
  const words = ['alpha', 'beta'].includes(all[0] ?? '') ? all.slice(1) : all;
  return startsWith(words, 'storage', 'rm') || startsWith(words, 'storage', 'buckets', 'delete');
}

function azDeletes({ args }: ServiceCall) {
  const words = operands(args, ['--subscription', '--output', '-o', '--query']);
  return startsWith(words, 'storage', 'blob', 'delete|delete-batch') || startsWith(words, 'storage', 'container', 'delete');
}

function rcloneDeletes({ args }: ServiceCall) {
  // rclone spells a dry run `-n` as well, alone or in a cluster such as `-vn`.
  if (switchedOn(args, arg => hasShortFlag(arg, 'n'))) return false;
  const words = operands(args, ['--config', '--log-file', '--log-level', '--transfers', '--checkers', '--filter',
    '--include', '--exclude', '--min-age', '--max-age', '--min-size', '--max-size', '--bwlimit']);
  return startsWith(words, 'delete|deletefile|purge|rmdir');
}

function wranglerDeletes({ args }: ServiceCall) {
  return startsWith(operands(args, ['-c', '--config', '-e', '--env', '--cwd']), 'r2', 'object|bucket', 'delete');
}

const COMPOSE_VALUED = ['-f', '--file', '-p', '--project-name', '--project-directory', '--profile', '--env-file',
  '--ansi', '--progress', '--parallel'];

function composeVolumesOption(arg: string) {
  if (/[\r\n\u2028\u2029]/.test(arg)) return false;
  const equals = arg.indexOf('=');
  const option = equals < 0 ? arg : arg.slice(0, equals);
  return option === '--volumes' || hasShortFlag(option, 'v');
}

function composeDeletes({ args }: ServiceCall) {
  const [subcommand] = operands(args, COMPOSE_VALUED);
  if (subcommand === 'rm') return true;
  if (subcommand !== 'down') return false;
  const options = args.slice(args.indexOf('down') + 1);
  return switchedOn(options, composeVolumesOption) || options.some(arg => /^--rmi(?:=|$)/.test(arg));
}

const CONTAINER_VALUED = ['-H', '--host', '--context', '-c', '--config', '-l', '--log-level', '--connection', '--url', '--root'];

function containerDeletes(call: ServiceCall) {
  const words = operands(call.args, CONTAINER_VALUED);
  if (words[0] === 'compose') return composeDeletes({ ...call, args: call.args.slice(call.args.indexOf('compose') + 1) });
  return startsWith(words, 'rm|rmi|prune') || startsWith(words, 'container|image|volume|network', 'rm|remove')
    || startsWith(words, 'system|container|image|volume|network|builder|buildx|pod|machine', 'prune');
}

const KUBE_VALUED = ['-n', '--namespace', '--context', '--kubeconfig', '--cluster', '--user', '-s', '--server',
  '--token', '--as', '--as-group', '-v', '--request-timeout'];

function kubectlDeletes({ args }: ServiceCall) {
  const [subcommand] = operands(args, KUBE_VALUED);
  return subcommand === 'delete' || (subcommand === 'apply' && switchedOn(args, arg => /^--prune(?:=.*)?$/.test(arg)));
}

function helmDeletes({ args }: ServiceCall) {
  const words = operands(args, ['-n', '--namespace', '--kube-context', '--kubeconfig', '--registry-config',
    '--repository-config', '--repository-cache']);
  // `del` and `un` are helm's own aliases of uninstall.
  return startsWith(words, 'uninstall|delete|del|un');
}

const SQL_QUOTED_TEXT = [/'(?:''|\\[\s\S]|[^'\\])*'/, /"(?:""|\\[\s\S]|[^"\\])*"/, /`[^`]*`/];
const SQL_COMMENTS = [/--[^\n]*/, /\/\*[\s\S]*?\*\//, /(?<=^|\s)#[^\n]*/];
/** Comments and quoted text in one pass, so a quote inside a comment (or the reverse) is not misread. */
const SQL_NOISE = new RegExp([...SQL_QUOTED_TEXT, ...SQL_COMMENTS].map(pattern => pattern.source).join('|'), 'g');

const SQL_DELETES = [
  // DROP and TRUNCATE only where a statement begins and names something: `TRUNCATE(x, 2)`, `ON COMMIT DROP`
  // and a user or file called `drop` delete nothing.
  /(?:^|;|\$\$|\b(?:BEGIN|THEN|ELSE)\b)\s*(?:DROP|TRUNCATE)\s+[^\s(]/i,
  /\bDELETE\s+(?:[\w.*]+(?:\s*,\s*[\w.*]+)*\s+)??FROM\b/i,
  // Dropping a default or a NOT NULL rule keeps every row and column.
  /\bALTER\s+TABLE\b[^;]*\bDROP\b(?!\s+(?:DEFAULT|NOT\s+NULL|IDENTITY|EXPRESSION)\b)/i,
];

function sqlDeletes(text: string) {
  const code = text.replace(SQL_NOISE, found => (/^['"`]/.test(found) ? ' x ' : ' '));
  // A client meta command such as `\c name` ends at its line, so the next line starts a statement.
  const statements = code.split(/(\r\n?|[\n\u2028\u2029])/).map(line => line.replace(/^\s*[\\.]\w.*$/, ';')).join('');
  return SQL_DELETES.some(pattern => pattern.test(statements));
}

function sqlArgument(arg: string) {
  if (/^--(?:command|execute|init-command)=/.test(arg)) return arg.slice(arg.indexOf('=') + 1);
  const space = arg.search(/\s/);
  if (space < 0) return arg;
  // A short option can carry its SQL in the same shell word, such as `-cDELETE FROM items`.
  const option = /^-[A-Za-z]*?[ce]/.exec(arg.slice(0, space));
  return option ? arg.slice(option[0].length) : arg;
}

/** SQL may arrive as an option value (attached or not), a bare operand, or standard input. */
function sqlClientDeletes({ args, stdin }: ServiceCall) {
  return args.some(arg => sqlDeletes(sqlArgument(arg))) || stdin.some(sqlDeletes);
}

const REDIS_DELETES = /^(?:flushall|flushdb|del|unlink)$/i;

function redisDeletes({ args, stdin }: ServiceCall) {
  const [command] = operands(args, ['-h', '-p', '-a', '-n', '-u', '-s', '-r', '-i', '--user', '--pass', '--pattern', '--count']);
  if (command !== undefined) return REDIS_DELETES.test(command);
  return stdin.some(text => text.split('\n').some(line => REDIS_DELETES.test(line.trim().split(/\s+/)[0]!)));
}

const MONGO_DELETES = /\.(?:drop\w*|delete(?:One|Many)|remove|findOneAndDelete|findByIdAndDelete)\s*\(/;

function mongoDeletes({ args }: ServiceCall) {
  return args.some((arg, index) => {
    const attached = arg.startsWith('--eval=');
    if (!attached && args[index - 1] !== '--eval') return false;
    const code = attached ? arg.slice('--eval='.length) : arg;
    return MONGO_DELETES.test(code.replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, ' x '));
  });
}

function mysqladminDeletes({ args }: ServiceCall) {
  return operands(args, ['-u', '--user', '-h', '--host', '-P', '--port', '-S', '--socket']).includes('drop');
}

function prismaDeletes({ args }: ServiceCall) {
  return startsWith(operands(args, ['--schema', '--config']), 'migrate', 'reset');
}

function railsDeletes({ args }: ServiceCall) {
  return args.some(arg => /^db:(?:drop|reset)(?::\w+)?$/.test(arg));
}

const CLIENTS: Readonly<Record<string, (call: ServiceCall) => boolean>> = {
  aws: awsDeletes, gsutil: gsutilDeletes, gcloud: gcloudDeletes, az: azDeletes, rclone: rcloneDeletes,
  wrangler: wranglerDeletes,
  docker: containerDeletes, podman: containerDeletes, 'docker-compose': composeDeletes, 'podman-compose': composeDeletes,
  kubectl: kubectlDeletes, oc: ({ args }) => operands(args, KUBE_VALUED)[0] === 'delete', helm: helmDeletes,
  dropdb: () => true, mysqladmin: mysqladminDeletes,
  psql: sqlClientDeletes, mysql: sqlClientDeletes, mariadb: sqlClientDeletes, sqlite3: sqlClientDeletes,
  'redis-cli': redisDeletes, mongosh: mongoDeletes, prisma: prismaDeletes, rails: railsDeletes, rake: railsDeletes,
};

/** A dry run or a help request deletes nothing, whichever client is asked. */
export const SERVICE_RULES: Readonly<Record<string, (call: ServiceCall) => boolean>> = Object.fromEntries(
  Object.entries(CLIENTS).map(([name, deletes]) => [name, (call: ServiceCall) => !onlyRehearses(call.args) && deletes(call)]),
);
