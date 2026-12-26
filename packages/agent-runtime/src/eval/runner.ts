export interface EvalStreamRun<Request, Event> {
  readonly request: Request;
  readonly events: AsyncIterable<Event>;
  stop(): Promise<void>;
}

export interface EvalStreamDriver<Request, Event> {
  start(input: { text: string; signal: AbortSignal }): Promise<EvalStreamRun<Request, Event>>;
}

/** Observe the admitted request and drain the stream, optionally stopping after an observed event. */
export async function captureEvalRun<Request, Event>(
  { driver, text, signal }: { driver: EvalStreamDriver<Request, Event>; text: string; signal: AbortSignal },
  { stopAfter }: { stopAfter?: (event: Event) => boolean } = {},
): Promise<{ request: Request; events: readonly Event[]; stopped: boolean }> {
  const run = await driver.start({ text, signal });
  const events: Event[] = [];
  let stop: Promise<{ error: unknown } | undefined> | undefined;
  try {
    for await (const event of run.events) {
      events.push(event);
      // Keep reading while the stop is in flight so drivers can deliver a terminal event.
      if (!stop && stopAfter?.(event)) stop = run.stop().then(() => undefined, error => ({ error }));
    }
  } finally {
    const failure = await stop;
    if (failure) throw failure.error;
  }
  return { request: run.request, events, stopped: stop !== undefined };
}

export interface EvalCase<Profile> {
  readonly id: string;
  run(input: { profile: Profile; signal: AbortSignal }): Promise<void>;
}

export interface EvalProfile<Profile> {
  readonly profile: Profile;
  assertClean(): Promise<void>;
  reset(): Promise<void>;
}

export interface EvalCaseResult {
  readonly id: string;
  readonly status: "passed" | "failed" | "timed-out" | "skipped";
  readonly errors: readonly string[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function executeCase<Profile>(
  test: EvalCase<Profile>, shared: EvalProfile<Profile>, timeoutMs: number,
): Promise<EvalCaseResult> {
  const controller = new AbortController();
  const signal = controller.signal;
  const errors: string[] = [];
  const timer = setTimeout(() => controller.abort(new Error("Evaluation timed out")), timeoutMs);
  try {
    await test.run({ profile: shared.profile, signal });
  } catch (error) {
    errors.push(errorMessage(error));
  } finally {
    clearTimeout(timer);
  }
  if (signal.aborted) return { id: test.id, status: "timed-out", errors: ["Evaluation timed out", ...errors] };
  return { id: test.id, status: errors.length ? "failed" : "passed", errors };
}

async function resetProfile<Profile>(shared: EvalProfile<Profile>): Promise<string | undefined> {
  try {
    await shared.reset();
    await shared.assertClean();
  } catch (error) {
    return errorMessage(error);
  }
}

/** Cases must honor cancellation and settle after their teardown. Never reuse a profile whose reset failed. */
export async function runEvalCases<Profile>(
  { shared, cases }: { shared: EvalProfile<Profile>; cases: readonly EvalCase<Profile>[] },
  { timeoutMs = 900_000 }: { timeoutMs?: number } = {},
): Promise<readonly EvalCaseResult[]> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new RangeError("Invalid evaluation timeout");
  }
  await shared.assertClean();
  const results: EvalCaseResult[] = [];
  let resetError: string | undefined;
  for (const test of cases) {
    if (resetError !== undefined) {
      results.push({ id: test.id, status: "skipped", errors: ["Shared profile is unavailable"] });
      continue;
    }
    const result = await executeCase(test, shared, timeoutMs);
    resetError = await resetProfile(shared);
    results.push(resetError === undefined ? result : {
      ...result, status: "failed", errors: [...result.errors, resetError],
    });
  }
  return results;
}
