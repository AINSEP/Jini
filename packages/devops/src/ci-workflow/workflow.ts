import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { isMap, parseDocument, type YAMLMap, type YAMLSeq } from 'yaml';
import { commandFindings, isRelease, isSetup, runsChecks, type Manifest } from './commands.js';
import { condition, hasScenario, type Failure, type PriorStep } from './conditions.js';

type Rule = 'check-skipped' | 'matrix-fail-fast' | 'check-command' | 'release-after-failure' | 'release-chain' | 'workflow-yaml';
export interface WorkflowFinding {
  file: string;
  job: string;
  step: string;
  rule: Rule;
  reason: string;
}

interface Scope {
  file: string;
  job: string;
  step: string;
  source?: YAMLMap | undefined;
}

interface Step {
  name?: string;
  id?: string;
  run?: string;
  uses?: string;
  if?: string | boolean;
  'working-directory'?: string;
  'continue-on-error'?: boolean | string;
}

interface Job {
  if?: string | boolean;
  needs?: string | string[];
  strategy?: { matrix?: unknown; 'fail-fast'?: unknown };
  defaults?: Defaults;
  steps?: Step[];
  uses?: string;
  environment?: unknown;
}

type Defaults = { run?: { 'working-directory'?: string } };
type Workflow = { jobs?: Record<string, Job>; defaults?: Defaults };
type PreviousStep = Failure & PriorStep & { label: string };
type StepKind = 'setup' | 'check' | 'release' | 'chain';

const setupAction = /^(?:actions\/(?:checkout|setup-[\w-]+|cache|download-artifact|upload-artifact)@|pnpm\/action-setup@|[^/@]+\/setup-[\w-]+@|\.\/\.github\/actions\/(?:restore|save)-)/i;
const releaseAction = /(?:^|[\/-])(?:publish|deploy|release|push|tag)(?:[\/.-]|@)/i;

function stepKind(step: Step, directory: string, manifests: Manifest[]): Exclude<StepKind, 'chain'> {
  if (isRelease(step.run ?? '', directory, manifests)) return 'release';
  if (step.uses && releaseAction.test(step.uses) && !setupAction.test(step.uses)) return 'release';
  if (setupAction.test(step.uses ?? '') || isSetup(step.run ?? '')) return 'setup';
  return 'check';
}

function hasMarker(source: YAMLMap | undefined, name: string): boolean {
  const marker = new RegExp(`^\\s*${name}:\\s*\\S`, 'm');
  return source?.items.some(({ key, value }) =>
    [key, value].some(node => {
      const comment = (node as { comment?: string } | null)?.comment;
      return !!comment && marker.test(comment);
    })) ?? false;
}

function report({ source, ...location }: Scope, rule: Rule, reason: string): WorkflowFinding[] {
  return hasMarker(source, `ci-guard-exception ${rule}`) ? [] : [{ ...location, rule, reason }];
}

/** A step marked `# ci-release-chain: <reason>` builds, signs or packages what its job ships, so it may stop
 * after a failure. The mark is refused elsewhere, so it cannot hide an ordinary check. */
function chainStep(
  { step, directory, shipping }: { step: Step; directory: string; shipping: boolean },
  { scope, manifests }: { scope: Scope; manifests: Manifest[] },
): { declared: boolean; findings: WorkflowFinding[] } {
  if (!hasMarker(scope.source, 'ci-release-chain')) return { declared: false, findings: [] };
  const refusal = !shipping ? 'this job publishes, deploys and releases nothing'
    : runsChecks(step.run ?? '', directory, manifests) ? 'this step runs tests, lint or type checks' : undefined;
  return { declared: !refusal, findings: refusal ? report(scope, 'release-chain', `ci-release-chain is refused: ${refusal}`) : [] };
}

/** Jobs that ship something or use a deployment environment, and every job those need. */
function shippingJobs(jobs: Record<string, Job>, defaults: Defaults | undefined, manifests: Manifest[]): Set<string> {
  const ships = (job: Job) => job.environment !== undefined || releaseAction.test(job.uses ?? '')
    || (job.steps ?? []).some(step => stepKind(step, stepDirectory(step, job, defaults), manifests) === 'release');
  const result = new Set(Object.keys(jobs).filter(name => ships(jobs[name]!)));
  for (const name of result) [jobs[name]?.needs ?? []].flat().forEach(need => result.add(need));
  return result;
}

function stepFailures(step: Step, kind: StepKind, prior: PreviousStep[], job: Job, scope: Scope): WorkflowFinding[] {
  const expression = condition(String(step.if ?? ''));
  if (kind === 'release') {
    const needed = [job.needs ?? []].flat().map(need => ({ need, label: `job ${need}` }));
    // A best-effort chain step the workflow tolerates does not make the job red, so it does not block shipping.
    const failure = [...prior.filter(item => !(item.chain && item.tolerated)), ...needed].find(candidate =>
      hasScenario({ expression, failure: candidate, mode: 'runs-release', job: condition(String(job.if ?? '')), prior }));
    return failure ? report(scope, 'release-after-failure', `can run after ${failure.label} fails; require success`) : [];
  }
  if (kind === 'setup' || kind === 'chain') return [];
  const failure = prior.find(candidate => hasScenario({ expression, failure: candidate, mode: 'skips-check', prior }));
  return failure ? report(scope, 'check-skipped', `can be skipped after ${failure.label} fails; use !cancelled() and gate only on setup prerequisites`) : [];
}

function stepDirectory(step: Step, job: Job, defaults: Defaults | undefined): string {
  return step['working-directory'] ?? job.defaults?.run?.['working-directory']
    ?? defaults?.run?.['working-directory'] ?? '.';
}

function stepScope(step: Step, index: number, node: unknown, scope: Scope): Scope {
  return { ...scope, step: step.name ?? step.id ?? step.uses ?? `#${index + 1}`, source: isMap(node) ? node : undefined };
}

type Context = { defaults: Defaults | undefined; manifests: Manifest[]; shipping: Set<string> };

function inspectSteps(job: Job, scope: Scope, { defaults, manifests, shipping }: Context): WorkflowFinding[] {
  const previous: PreviousStep[] = [];
  const nodes = scope.source?.get('steps', true) as YAMLSeq | undefined;
  return (job.steps ?? []).flatMap((step, index) => {
    const location = stepScope(step, index, nodes?.items[index], scope);
    const directory = stepDirectory(step, job, defaults);
    const found = stepKind(step, directory, manifests);
    const chain = chainStep({ step, directory, shipping: shipping.has(scope.job) }, { scope: location, manifests });
    const kind = chain.declared && found !== 'release' ? 'chain' : found;
    const findings = stepFailures(step, kind, previous, job, location);
    previous.push({
      label: location.step,
      step: step.id?.toLowerCase() ?? `#${index + 1}`,
      gate: condition(String(step.if ?? '')),
      setup: kind === 'setup' || kind === 'chain',
      chain: kind === 'chain',
      tolerated: step['continue-on-error'] === true,
    });
    return [...chain.findings, ...findings, ...commandFindings(step.run ?? '', directory, manifests)
      .flatMap(reason => report(location, 'check-command', reason))];
  });
}

function matrixFindings(job: Job, scope: Scope): WorkflowFinding[] {
  if (job.strategy?.matrix === undefined || job.strategy['fail-fast'] === false) return [];
  const strategy = scope.source?.get('strategy', true);
  return report({ ...scope, step: 'strategy', source: isMap(strategy) ? strategy : undefined },
    'matrix-fail-fast', 'set strategy.fail-fast to false');
}

function reusableReleaseFindings(job: Job, scope: Scope): WorkflowFinding[] {
  if (!job.uses || !releaseAction.test(job.uses)) return [];
  const gate = condition(String(job.if ?? ''));
  const failure = [job.needs ?? []].flat().find(need => hasScenario({ expression: 'true', failure: { need }, mode: 'runs-release', job: gate }));
  return failure ? report({ ...scope, step: 'uses' }, 'release-after-failure', `can run after job ${failure} fails; require success`) : [];
}

function inspectJob(job: Job, scope: Scope, context: Context): WorkflowFinding[] {
  return [...matrixFindings(job, scope), ...inspectSteps(job, scope, context), ...reusableReleaseFindings(job, scope)];
}

export function inspectWorkflow(file: string, input: string, manifests: Manifest[] = []): WorkflowFinding[] {
  const document = parseDocument(input, { merge: true });
  const base = { file, job: 'workflow', step: 'parse' };
  // Parser messages can quote workflow contents. Keep the error code and source location.
  if (document.errors.length) return document.errors.flatMap(({ code, linePos }) => {
    const position = linePos?.[0];
    const location = position ? ` at line ${position.line}, column ${position.col}` : '';
    return report(base, 'workflow-yaml', `Invalid workflow YAML (${code})${location}`);
  });
  try {
    const workflow = document.toJS() as Workflow | null;
    const jobs = workflow?.jobs ?? {};
    const context = { defaults: workflow?.defaults, manifests, shipping: shippingJobs(jobs, workflow?.defaults, manifests) };
    return Object.entries(jobs).flatMap(([job, value]) => {
      const source = document.getIn(['jobs', job], true);
      return inspectJob(value, { file, job, step: 'job', source: isMap(source) ? source : undefined }, context);
    });
  } catch (error) {
    return report(base, 'workflow-yaml', `Could not inspect workflow: ${describeErrorForLog({ err: error })}`);
  }
}
