import { TEST_RUN_NAME_HEADER, validTestRunId, validTestRunName } from '@jini-ai/core/contracts/observability';
import type { TestEvidenceKind, TestRunEvidence } from '@jini-ai/core/contracts/observability-module';

const randomHex = (bytes: number): string => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, '0')).join('');

/** One scope per browser test. Use its fetch for both app requests and browser telemetry. */
export function createObservabilityTestRun({ testName, testRunId = randomHex(16) }: { testName: string; testRunId?: string }) {
  if (!validTestRunName(testName) || !validTestRunId(testRunId)) {
    throw new TypeError('Use an identifier for the test name and a 32-digit lowercase hex run id.');
  }
  function headers(input?: HeadersInit): Headers {
    const result = new Headers(input);
    result.set(TEST_RUN_NAME_HEADER, testName);
    result.set('traceparent', `00-${testRunId}-${randomHex(8)}-01`);
    return result;
  }
  function wrapFetch(send: typeof fetch): typeof fetch {
    return (request, init) => {
      const inherited = request instanceof Request ? request.headers : undefined;
      // Use a same-origin transport so test correlation never accompanies an off-origin request.
      return send(request, { ...init, headers: headers(init?.headers ?? inherited), mode: 'same-origin' });
    };
  }
  return { testName, testRunId, headers, wrapFetch };
}

export interface TestEvidenceExpectation {
  readonly kind: TestEvidenceKind;
  readonly name: string;
  /** A known record id detects a missing record even when other calls share its name. */
  readonly id?: string;
  readonly count?: number;
  readonly maxDurationMs?: number;
}

function checkRecord(report: TestRunEvidence, { kind, name, id, count = 1, maxDurationMs }: TestEvidenceExpectation): string[] {
  const records = report.records.filter(record => record.kind === kind && record.name === name && (id === undefined || id === record.id));
  const messages: string[] = [];
  if (records.length < count) messages.push(`${kind} ${name}: expected at least ${count} records, found ${records.length}`);
  // A record that never finished cannot prove a timing budget passed.
  if (maxDurationMs !== undefined && records.some(({ durationMs }) => durationMs === null || durationMs > maxDurationMs)) {
    messages.push(`${kind} ${name}: unfinished or exceeded ${maxDurationMs} ms`);
  }
  return messages;
}

/** Check missing evidence and duration budgets in the same snapshot as unexpected failures. */
export function assertObservabilityTestRun(report: TestRunEvidence, required: {
  readonly testRunId: string;
  readonly testName: string;
  readonly records?: readonly TestEvidenceExpectation[];
  readonly knownFailureIds?: readonly string[];
}): void {
  const problems: string[] = [];
  if (report.testRunId !== required.testRunId || report.testName !== required.testName) problems.push('Test run evidence is missing or belongs to another test.');
  if (report.truncated) problems.push('Test run evidence is incomplete.');
  const allowed = new Set(required.knownFailureIds);
  for (const evidence of report.records) {
    if (evidence.failed && !allowed.has(evidence.id)) problems.push(`Unexpected ${evidence.kind} failure: ${evidence.name} (${evidence.id})`);
  }
  for (const expectation of required.records ?? []) problems.push(...checkRecord(report, expectation));
  if (problems.length > 0) throw new Error(problems.join('\n'));
}
