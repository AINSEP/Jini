/**
 * Vitest reporter for scripts/coverage-gate.mjs: writes what Vitest itself decided about a run to the
 * file named by JINI_VITEST_VERDICT, so the gate never has to read log text.
 *
 * Vitest reports test results to reporters first and checks coverage thresholds afterwards, with no
 * reporter hook for the outcome. The provider's `reportThresholds` is wrapped to record it. If a Vitest
 * upgrade renames that method, `thresholdsMissed` stays false and the gate fails the run instead of
 * forgiving it; scripts/__tests__/coverage-gate.test.ts runs a real Vitest to catch the rename.
 */
import { writeFileSync } from 'node:fs';
import { relative } from 'node:path';

export default class VerdictReporter {
  result = { state: null, tests: 0, failedTests: 0, failedFiles: [], unhandledErrors: 0, thresholdsMissed: false };

  onInit(vitest) {
    this.root = vitest.config.root;
    const provider = vitest.coverageProvider;
    const report = provider?.reportThresholds?.bind(provider);
    if (!report) return;
    provider.reportThresholds = async (...args) => {
      // Vitest signals a missed threshold only through the exit code, so clear it around the check.
      const before = process.exitCode;
      process.exitCode = 0;
      try {
        await report(...args);
        this.result.thresholdsMissed = Boolean(process.exitCode);
        this.write();
      } finally {
        process.exitCode ||= before;
      }
    };
  }

  onTestRunEnd(modules, unhandledErrors, state) {
    const tests = modules.flatMap(module => [...module.children.allTests()]);
    Object.assign(this.result, {
      state,
      tests: tests.length,
      failedTests: tests.filter(test => test.result().state === 'failed').length,
      // A module is not ok when a test or hook failed in it, or when it did not load at all.
      failedFiles: modules.filter(module => !module.ok()).map(module => relative(this.root, module.moduleId)),
      unhandledErrors: unhandledErrors.length,
    });
    this.write();
  }

  write() {
    if (process.env.JINI_VITEST_VERDICT) writeFileSync(process.env.JINI_VITEST_VERDICT, JSON.stringify(this.result));
  }
}
