import { stagedOxlint } from './staged-oxlint.js';
import { projectRoot } from './compiler.js';
import { checkGeneratedApp, type GeneratedAppFinding } from './index.js';
import { sourceMap } from './sources.js';

/** Run the fixed Oxlint correctness rules over staged source as well as the source-only checks. */
export async function checkGeneratedAppWithOxlint(
  { sources }: { sources: Readonly<Record<string, string>> },
  { browser = false }: { browser?: boolean } = {},
): Promise<{ findings: GeneratedAppFinding[]; ok: boolean }> {
  const files = sourceMap(sources);
  const diagnostics = await stagedOxlint(files, {}, ['-D', 'no-debugger']);
  // A caller can change its object during I/O. Check the exact corpus already staged.
  const snapshot = Object.fromEntries([...files].map(([path, text]) => [path.slice(projectRoot.length), text]));
  const standard = await checkGeneratedApp({ sources: snapshot }, { browser });
  const findings: GeneratedAppFinding[] = diagnostics.map(item => ({
    path: item.filename.replace(/^\.\//u, ''),
    line: item.labels?.[0]?.span?.line ?? 1,
    rule: item.code,
    severity: item.severity === 'error' ? 'error' : 'warning',
  }));
  return { findings: [...standard.findings, ...findings], ok: standard.ok && !findings.some(item => item.severity === 'error') };
}
