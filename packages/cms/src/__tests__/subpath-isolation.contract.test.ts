import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// Vitest 3 fails a synchronous test that overruns its timeout (Vitest 2 could not).
// Audit every CMS entry with its transitive imports, as the Core settings contract does for Core.
it("keeps every CMS subpath isolated at runtime and installation", async () => {
  const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
  // Resolve the source guard at runtime so the CMS compiler never includes repository tooling
  // outside its src root. The test invokes the SAME guard used by guard and guard:drift.
  const guardPath = fileURLToPath(new URL("../../../../scripts/check-subpath-isolation.ts", import.meta.url));
  const { auditSubpathIsolation } = await import(guardPath);
  const violations = auditSubpathIsolation({ repoRoot }, { packageName: "@jini-ai/cms" }).findings.filter(
    (finding: { package: string; kind: string }) => finding.package === "@jini-ai/cms"
      && ["a", "b", "resolution"].includes(finding.kind),
  );
  expect(violations).toEqual([]);
}, 210_000);
