import { describe, expect, it } from 'vitest';
import * as daemon from '../index.js';

// Public values retained by the daemon root entry.
describe('package barrel', () => {
  it('re-exports every top-level value across the kernel modules it aggregates', () => {
    const expected = [
      // event-log.ts
      'createInMemoryEventLog',
      // close-status.ts
      'classifyRunCloseStatus',
      'createInactivityWatchdog',
      // run-lifecycle.ts
      'createRunLifecycle',
      // tool-executor.ts
      'createToolExecutor',
      // delegated-tool-bridge.ts
      'createDelegatedToolBridge',
      // frontend-session-registry.ts
      'createFrontendSessionRegistry',
      // agent-executor/index.ts
      'AgentExecutorError',
      'createAgentExecutor',
      // tokens.ts
      'RunLifecycleToken',
      'EventLogToken',
      'ToolExecutorToken',
      'AgentExecutorToken',
      // run/core/retry.ts
      'resumableFromProcessExit',
      'runResultFromStatus',
      'deriveRunErrorCode',
      'computeRetryBackoffMs',
      'decideSafeRunRetry',
      'classifyProcessExitFailure',
      'summarizeRunDiagnosticsForAnalytics',
      'collectStderrTailSummary',
      'collectStdoutTailSummary',
      'DEFAULT_MAX_TERMINAL_RUNS',
      'DEFAULT_SLOW_RUN_THRESHOLD_MS',
      'resolveIdempotentReplayRunId',
      'registerIdempotencyKeyIfPresent',
      'clearIdempotencyIndexEntryIfMatching',
      'buildStartPayload',
      'deliverReplayedEvents',
      'deliverUndeliveredEvents',
      'finishStreamSubscription',
      'computeRetentionDelayMs',
      'armWatchdogIfConfigured',
      'armSlowRunWatchdogIfConfigured',
    ] as const;
    for (const name of expected) {
      expect(daemon[name as keyof typeof daemon]).toBeDefined();
    }
  });
});
