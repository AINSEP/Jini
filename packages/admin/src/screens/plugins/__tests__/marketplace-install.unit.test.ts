import { describe, expect, it, vi } from "vitest";
import { installMarketplaceListing } from "../AgentPluginMarketplace.js";

const listing = {
  publisherIdentity: "example/notes",
  version: "1.0.0",
  description: "Organize notes.",
  sha256: "a".repeat(64),
};

function setup(sha256 = listing.sha256) {
  const file = new File(["zip bytes"], "notes.zip");
  const port = { list: vi.fn(), download: vi.fn().mockResolvedValue(file) };
  const result = { alreadyInstalled: false, agentPlugin: null };
  const installer = { sha256: vi.fn().mockResolvedValue(sha256), installZip: vi.fn().mockResolvedValue(result) };
  return { file, port, result, installer };
}

describe("marketplace installation", () => {
  it("sends only the verified catalog revision through the existing upload flow", async () => {
    const { file, port, result, installer } = setup();
    expect(await installMarketplaceListing({ listing, port, installer })).toEqual(result);
    expect(port.download).toHaveBeenCalledWith({
      publisherIdentity: listing.publisherIdentity, version: listing.version, sha256: listing.sha256,
    });
    expect(installer.sha256).toHaveBeenCalledWith({ file });
    expect(installer.installZip).toHaveBeenCalledExactlyOnceWith({ file, sha256: listing.sha256 });
  });

  it("refuses mismatched bytes without uploading or replacing a plugin", async () => {
    const { port, installer } = setup("b".repeat(64));
    await expect(installMarketplaceListing({ listing, port, installer })).rejects.toThrow("Catalog archive digest mismatch");
    expect(installer.installZip).not.toHaveBeenCalled();
  });
});
