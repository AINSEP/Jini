import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { managedDownload } from "../../download.js";
import { removeManagedDownload } from "../../download-maintenance.js";
import { createManagedDownloadRegistry, defaultManagedDownloadRegistry } from "../../download-registry.js";
import { MANAGED_DOWNLOAD_ERROR_CODES } from "../../download-types.js";

const BODY = "isolated registry payload";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** A fetch that holds the response until `release()` so the download stays in flight. */
function gatedFetch(): { fetch: typeof globalThis.fetch; release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
  const fetch = (async () => {
    await gate;
    return new Response(BODY, { status: 200, headers: { "content-length": String(Buffer.byteLength(BODY)) } });
  }) as typeof globalThis.fetch;
  return { fetch, release };
}

describe("managed download registry injection", () => {
  it("tracks an in-flight download only in the registry it was started with", async () => {
    const basePath = join(mkdtempSync(join(tmpdir(), "jini-dl-registry-")), "downloads");
    const registry = createManagedDownloadRegistry();
    const { fetch, release } = gatedFetch();
    const target = { basePath, bucket: "updates", fileName: "installer.bin" };
    const running = managedDownload(
      { ...target, fetch, payload: { checksum: { algorithm: "sha256", value: sha256(BODY) }, url: "https://example.test/a.bin" } },
      { registry },
    );

    expect(registry.targets.size).toBe(1);
    expect(registry.tasks.size).toBe(1);
    expect(defaultManagedDownloadRegistry.targets.size).toBe(0);
    await expect(removeManagedDownload(target, { registry })).rejects.toMatchObject({
      code: MANAGED_DOWNLOAD_ERROR_CODES.TARGET_LOCKED,
    });

    release();
    const result = await running;
    expect(readFileSync(result.path, "utf8")).toBe(BODY);
    expect(registry.targets.size).toBe(0);
    expect(registry.tasks.size).toBe(0);
    await expect(removeManagedDownload(target, { registry })).resolves.toEqual({ removed: true });
  });
});
