import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { isAlias, isMap, isScalar, isSeq, parseDocument, visit, type Document, type YAMLMap } from 'yaml';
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
  if (isRelease(step.run ?? '', directory, manifests)) return true;
  return !!step.uses && releaseAction.test(step.uses) && !setupAction.test(step.uses);
}

function stepKind(step: Step, directory: string, manifests: Manifest[], marked: boolean): 'setup' | 'check' | 'release' {
  if (isReleaseStep(step, directory, manifests)) return 'release';
  if (marked) return 'setup';
  if (setupAction.test(step.uses ?? '') || isSetup(step.run ?? '')) return 'setup';
  return 'check';
}

function hasInlineMarker(source: YAMLMap | undefined, marker: RegExp): boolean {
  return source?.items.some(({ key, value }) =>
    [key, value].some(node => {
      const comment = (node as { comment?: string } | null)?.comment;
      return !!comment && marker.test(comment);
    })) ?? false;
}

function report({ source, ...location }: Scope, rule: Rule, reason: string): WorkflowFinding[] {
  return hasInlineMarker(source, new RegExp(`^\\s*ci-guard-exception ${rule}:\\s*\\S`, 'm')) ? [] : [{ ...location, rule, reason }];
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

/** The node an alias points at; any other node unchanged. */
function resolved(node: unknown, document: Document): unknown {
  return isAlias(node) ? node.resolve(document) : node;
}

/** A key's node as `toJS` reads it: aliases followed, and a `<<` merge searched when the key is not
 * written on the map itself. @complexity O(pairs across the merged maps). */
function field(map: YAMLMap | undefined, name: string, document: Document): unknown {
  if (!map) return undefined;
  if (map.has(name)) return resolved(map.get(name, true), document);
  const merged = map.items.filter(({ key }) => isScalar(key) && typeof key.value === 'symbol')
    .flatMap(({ value }) => {
      const source = resolved(value, document);
      return isSeq(source) ? source.items.map(item => resolved(item, document)) : [source];
    });
  for (const source of merged) {
    const found = isMap(source) ? field(source, name, document) : undefined;
    if (found !== undefined) return found;
  }
  return undefined;
}

function isStepList(steps: unknown): boolean {
  return Array.isArray(steps) && steps.every(step => typeof step === 'object' && step !== null && !Array.isArray(step));
}

function inspectSteps(job: Job, defaults: Defaults | undefined, scope: Scope, manifests: Manifest[], document: Document): WorkflowFinding[] {
  if (job.steps != null && !isStepList(job.steps)) {
    return report({ ...scope, step: 'steps' }, 'workflow-yaml', 'Could not read steps: expected a list of step mappings');
  }
  const previous: PreviousStep[] = [];
  const nodes = field(scope.source, 'steps', document);
  return (job.steps ?? []).flatMap((step, index) => {
    const node = isSeq(nodes) ? resolved(nodes.items[index], document) : undefined;
    const location = stepScope(step, index, node, scope);
    const directory = stepDirectory(step, job, defaults);
    const marked = hasInlineMarker(location.source, /^[\t\v\f\p{Zs}\uFEFF]*ci-guard-setup:\s*\S/mu);
    const kind = stepKind(step, directory, manifests, marked);
    const findings = stepFailures(step, kind, previous, job, location);
    const markedSetup = marked && kind === 'setup';
    if (markedSetup && step['continue-on-error'] === true) {
      findings.push(...report(location, 'check-command', 'continue-on-error hides a setup failure'));
    }
    previous.push({
      label: location.step,
      step: step.id?.toLowerCase() ?? `#${index + 1}`,
      gate: condition(String(step.if ?? '')),
      setup: kind === 'setup',
      tolerated: step['continue-on-error'] === true,
    });
    return [...findings, ...commandFindings(step.run ?? '', directory, manifests, markedSetup)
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

function inspectJob(job: Job, defaults: Defaults | undefined, scope: Scope, manifests: Manifest[], document: Document): WorkflowFinding[] {
  return [...matrixFindings(job, scope), ...inspectSteps(job, defaults, scope, manifests, document), ...reusableReleaseFindings(job, scope)];
}

/** Aliases with no anchor, each with the job it sits in. `toJS` would throw without naming one. */
function unresolvedAliases(document: Document): string[] {
  const jobs: string[] = [];
  visit(document, {
    Alias(_key, alias, path) {
      if (alias.resolve(document)) return;
      const at = path.findIndex(node => 'key' in node && String(node.key) === 'jobs');
      const job = path.slice(at + 1).find(node => 'key' in node) as { key: unknown } | undefined;
      jobs.push(at >= 0 && job ? String(job.key) : 'workflow');
    },
  });
  return [...new Set(jobs)];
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
  const unresolved = unresolvedAliases(document);
  if (unresolved.length) return unresolved.flatMap(job => report({ ...base, job }, 'workflow-yaml', 'Could not resolve a YAML alias: no anchor comes before it'));
  try {
    const workflow = document.toJS() as Workflow | null;
    return Object.entries(workflow?.jobs ?? {}).flatMap(([job, value]) => {
      const jobs = field(document.contents as YAMLMap, 'jobs', document);
      const source = field(isMap(jobs) ? jobs : undefined, job, document);
      return inspectJob(value, workflow?.defaults, { file, job, step: 'job', source: isMap(source) ? source : undefined }, manifests, document);
    });
  } catch (error) {
    return report(base, 'workflow-yaml', `Could not inspect workflow: ${describeErrorForLog({ err: error })}`);
  }
}
