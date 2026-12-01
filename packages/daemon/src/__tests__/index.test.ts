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
      'resolveTimeoutMs',
      'createInactivityWatchdog',
      // run-lifecycle.ts
      'createRunLifecycle',
      // tool-executor.ts
      'createToolExecutor',
      // delegated-tool-bridge.ts
      'serializeDelegatedToolOutput',
      'createDelegatedToolBridge',
      // frontend-session-registry.ts
      'createFrontendSessionRegistry',
      // agent-executor.ts
      'isSupportedStreamFormat',
      'translateAgentRuntimeEvent',
      'AgentExecutorError',
      'createAgentExecutor',
      // tokens.ts
      'RunLifecycleToken',
      'EventLogToken',
      'AgentExecutorToken',
      // legacy-data-migration.ts
      'LegacyMigrationError',
      'dataDirIsEmptyOrFresh',
      'legacyDirHasPayload',
      'dataDirHasExistingPayload',
      'promoteStaged',
      'migrateLegacyDataDirSync',
      'resumableFromProcessExit',
    ] as const;
    for (const name of expected) {
      expect(daemon[name as keyof typeof daemon]).toBeDefined();
    }
  });
});
