/** A host may keep the two grant columns as jsonb, which keeps the value and not the spelling. */
import { expect, test } from "vitest";
import { applyExternalMcpAccess, saveExternalMcpServer } from "../store.js";
import { externalMcpAccessSnapshot, parseExternalMcpJsonArray, readExternalMcpToolGrants } from "../access.js";
import type { ExternalMcpServerRecord } from "@jini-ai/core/contracts/hosted-mcp";

const roundTrip = (raw: string | null) => (raw === null ? null : JSON.stringify(JSON.parse(raw)));
const none = { allowedToolNames: [], writeAllowedToolNames: [] };
const every = { allowedToolNames: ["*"], writeAllowedToolNames: ["*"] };

/** A repository that stores both lists the way a jsonb column returns them. */
function jsonbRepo() {
  let row: ExternalMcpServerRecord | null = null;
  const stored = (next: ExternalMcpServerRecord) => ({ ...next,
    allowedToolNames: roundTrip(next.allowedToolNames), writeAllowedToolNames: roundTrip(next.writeAllowedToolNames) });
  return {
    row: () => row!,
    seed: (next: ExternalMcpServerRecord) => { row = next; },
    findByServerId: async () => row,
    list: async () => (row ? [row] : []),
    insert: async ({ record }: { record: ExternalMcpServerRecord }) => { row = stored(record); return true; },
    upsert: async (next: ExternalMcpServerRecord) => { row = stored(next); },
    updateIfVersion: async ({ record }: { record: ExternalMcpServerRecord }) => { row = stored(record); return true; },
    updateAccessIfCurrent: async ({ access }: { access: Pick<ExternalMcpServerRecord, "enabled" | "allowedToolNames" | "writeAllowedToolNames"> }) => {
      row = stored({ ...row!, ...access });
      return true;
    },
  };
}

const clock = { nowMs: () => Date.parse("2031-01-02T03:04:05.000Z") } as never;

async function savedAccess(allowed: string[], write: string[] = []) {
  const repo = jsonbRepo();
  repo.seed({ allowedToolNames: "[]", writeAllowedToolNames: "[]" } as ExternalMcpServerRecord);
  await applyExternalMcpAccess({ repo, clock, workspaceId: "ws", serverId: "server", principalId: "owner",
    expected: {} as never, access: { enabled: true, allowedToolNames: allowed, writeAllowedToolNames: write } });
  return repo.row();
}

test("switching every tool off survives a JSON round trip", async () => {
  const row = await savedAccess([]);
  for (const strict of [false, true]) expect(readExternalMcpToolGrants(row, { strict })).toEqual(none);
  // A parser that does not know the marker sees one name that no tool can have.
  expect(parseExternalMcpJsonArray({ raw: row.allowedToolNames }, { strict: true })).toEqual([""]);
});

test("a saved tool list is written unchanged", async () => {
  const row = await savedAccess(["read"], ["read"]);
  expect([row.allowedToolNames, row.writeAllowedToolNames]).toEqual(['["read"]', '["read"]']);
});

test.each([["[ ]", "[]"], ["[ ]", null]])("an existing %j row still reads as none", (allowed, write) => {
  for (const strict of [false, true]) {
    expect(readExternalMcpToolGrants({ allowedToolNames: allowed, writeAllowedToolNames: write }, { strict })).toEqual(none);
  }
});

test.each([[null, null], ["[]", "[]"], [null, "[]"]])("a never-configured row (%j, %j) still reads as every tool", (allowed, write) => {
  expect(readExternalMcpToolGrants({ allowedToolNames: allowed, writeAllowedToolNames: write })).toEqual(every);
});

test("a driver that decodes list columns preserves empty and wildcard values", () => {
  expect(parseExternalMcpJsonArray({ raw: [] }, { strict: true })).toEqual([]);
  expect(parseExternalMcpJsonArray({ raw: ["*"] }, { strict: true })).toEqual(every.allowedToolNames);
  expect(() => parseExternalMcpJsonArray({ raw: [1] }, { strict: true })).toThrow("unreadable tool list");
});

test.each([false, true])("decoded JSONB grants preserve defaults and deliberate clears (strict: %s)", strict => {
  expect(readExternalMcpToolGrants({ allowedToolNames: [], writeAllowedToolNames: [] }, { strict })).toEqual(every);
  expect(readExternalMcpToolGrants({ allowedToolNames: [""], writeAllowedToolNames: [] }, { strict })).toEqual(none);
});

test.each(["[ ]", '[""]'])("saving a %j row again without naming grants keeps it as none", async allowed => {
  const repo = jsonbRepo();
  const input = { workspaceId: "ws", enabled: true, serverId: "server", transport: "stdio", command: "server", args: "", authMode: "none" };
  const deps = { repo, clock, sealer: {}, keyring: {}, vaultErrors: {}, assertFreeField: () => {},
    credential: { messages: {} }, settingsLink: "Settings", reauthRequiredCode: "SIGN_IN" } as never;
  await saveExternalMcpServer(deps, { ...input, allowedToolNames: "" } as never);
  repo.seed({ ...repo.row(), allowedToolNames: allowed });
  const view = await saveExternalMcpServer(deps, input as never);
  expect(view.allowedToolNames).toEqual([]);
  expect(view.writeAllowedToolNames).toEqual([]);
  expect(readExternalMcpToolGrants(repo.row())).toEqual(none);
  expect(externalMcpAccessSnapshot({ record: repo.row() }).allowedToolNames).toBe('[""]');
});
