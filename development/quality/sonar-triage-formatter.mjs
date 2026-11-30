import { createSonarReport } from './sonar-report.mjs';

// ESLint's formatter interface supplies results and an optional context as positional arguments.
export default function sonarTriage(results, context = {}) {
  const report = createSonarReport({ results, cwd: context.cwd ?? process.cwd() });
  return `${JSON.stringify(report, null, 2)}\n`;
}
