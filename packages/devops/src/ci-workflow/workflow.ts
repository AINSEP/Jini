import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { isMap, parseDocument, type YAMLMap, type YAMLSeq } from 'yaml';
import { commandFindings, isRelease, isSetup, type Manifest } from './commands.js';
import { condition, hasScenario, type Failure, type PriorStep } from './conditions.js';

type Rule = 'check-skipped' | 'matrix-fail-fast' | 'check-command' | 'release-after-failure' | 'workflow-yaml';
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
}

type Defaults = { run?: { 'working-directory'?: string } };
type Workflow = { jobs?: Record<string, Job>; defaults?: Defaults };
type PreviousStep = Failure & PriorStep & { label: string };

const setupAction = /^(?:actions\/(?:checkout|setup-[\w-]+|cache|download-artifact|upload-artifact)@|pnpm\/action-setup@|[^/@]+\/setup-[\w-]+@|\.\/\.github\/actions\/(?:restore|save)-)/i;
const releaseAction = /(?:^|[\/-])(?:publish|deploy|release|push|tag)(?:[\/.-]|@)/i;

function isReleaseStep(step: Step, directory: string, manifests: Manifest[]): boolean {
  return isRelease(step.run ?? '', directory, manifests)
    || Boolean(step.uses && releaseAction.test(step.uses) && !setupAction.test(step.uses));
}

function stepKind(step: Step, directory: string, manifests: Manifest[], source: YAMLMap | undefined): 'setup' | 'check' | 'release' {
  // An explicit setup marker cannot change the checks applied to a recognized release.
  if (isReleaseStep(step, directory, manifests)) return 'release';
  if (setupAction.test(step.uses ?? '') || isSetup(step.run ?? '')) return 'setup';
  if (hasStepComment(source, /^[ \t]*ci-guard-setup:[ \t]*\S/m)) return 'setup';
  return 'check';
}

function hasException(source: YAMLMap | undefined, rule: Rule): boolean {
  const marker = new RegExp(`^\\s*ci-guard-exception ${rule}:\\s*\\S`, 'm');
  return hasStepComment(source, marker);
}

function hasStepComment(source: YAMLMap | undefined, marker: RegExp): boolean {
  return source?.items.some(({ key, value }) =>
    [key, value].some(node => {
      const comment = (node as { comment?: string } | null)?.comment;
      return !!comment && marker.test(comment);
    })) ?? false;
}

function report({ source, ...location }: Scope, rule: Rule, reason: string): WorkflowFinding[] {
  return hasException(source, rule) ? [] : [{ ...location, rule, reason }];
}

function stepFailures(step: Step, kind: string, prior: PreviousStep[], job: Job, scope: Scope): WorkflowFinding[] {
  const expression = condition(String(step.if ?? ''));
  if (kind === 'release') {
    const needed = [job.needs ?? []].flat().map(need => ({ need, label: `job ${need}` }));
    const failure = [...prior, ...needed].find(candidate =>
      hasScenario({ expression, failure: candidate, mode: 'runs-release', job: condition(String(job.if ?? '')), prior }));
    return failure ? report(scope, 'release-after-failure', `can run after ${failure.label} fails; require success`) : [];
  }
  if (kind === 'setup') return [];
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

function inspectSteps(job: Job, defaults: Defaults | undefined, scope: Scope, manifests: Manifest[]): WorkflowFinding[] {
  const previous: PreviousStep[] = [];
  const nodes = scope.source?.get('steps', true) as YAMLSeq | undefined;
  return (job.steps ?? []).flatMap((step, index) => {
    const location = stepScope(step, index, nodes?.items[index], scope);
    const directory = stepDirectory(step, job, defaults);
    const kind = stepKind(step, directory, manifests, location.source);
    const findings = stepFailures(step, kind, previous, job, location);
    previous.push({
      label: location.step,
      step: step.id?.toLowerCase() ?? `#${index + 1}`,
      gate: condition(String(step.if ?? '')),
      setup: kind === 'setup',
      tolerated: step['continue-on-error'] === true,
    });
    return [...findings, ...commandFindings(step.run ?? '', directory, manifests)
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

function inspectJob(job: Job, defaults: Defaults | undefined, scope: Scope, manifests: Manifest[]): WorkflowFinding[] {
  return [...matrixFindings(job, scope), ...inspectSteps(job, defaults, scope, manifests), ...reusableReleaseFindings(job, scope)];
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
    return Object.entries(workflow?.jobs ?? {}).flatMap(([job, value]) => {
      const source = document.getIn(['jobs', job], true);
      return inspectJob(value, workflow?.defaults, { file, job, step: 'job', source: isMap(source) ? source : undefined }, manifests);
    });
  } catch (error) {
    return report(base, 'workflow-yaml', `Could not inspect workflow: ${describeErrorForLog({ err: error })}`);
  }
}
