import { inspectTarget, type TransferNaming } from "../index.js";

export async function pickedSiteSchema({ site, naming }: { site: string; naming: TransferNaming }): Promise<string> {
  const result = await inspectTarget({
    site,
    naming,
    target: {
      describe() { throw new Error("Unexpected describe"); },
      runScript() { throw new Error("Unexpected script"); },
      async query(sql) {
        if (sql.includes("current_setting")) return { ok: true, value: [["160000", "t"]] };
        if (sql.includes("FROM pg_class")) return { ok: true, value: [] };
        if (sql.includes("FROM pg_namespace")) return { ok: true, value: [[naming.defaultSchema]] };
        throw new Error(`Unexpected query: ${sql}`);
      },
    },
  });
  if (!result.ok || result.schemaState !== "absent" || result.schema === null) {
    throw new Error("Expected an available per-site schema");
  }
  return result.schema;
}
