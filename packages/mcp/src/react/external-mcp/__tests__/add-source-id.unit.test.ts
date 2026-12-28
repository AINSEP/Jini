import { expect, it, vi } from "vitest";
import { addSource } from "../hooks/external-mcp-source-actions.js";

it("refuses a badly formed server ID before saving", async () => {
  const saveExternalMcpServer = vi.fn();
  const required = { input: { fields: { id: "my server!" } }, port: { saveExternalMcpServer }, t: (key: string) => key };
  const result = await addSource(required as unknown as Parameters<typeof addSource>[0]);
  expect(result).toMatchObject({ ok: false, message: expect.stringContaining("An ID starts with a letter or number") });
  expect(saveExternalMcpServer).not.toHaveBeenCalled();
});
