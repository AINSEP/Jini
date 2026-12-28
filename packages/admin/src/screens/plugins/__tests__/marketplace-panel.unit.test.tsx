// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { AgentPluginMarketplace } from "../AgentPluginMarketplace.js";

afterEach(cleanup);

it("retries a failed catalog and installs the listed revision through the existing uploader", async () => {
  const digest = "a".repeat(64);
  const listing = { publisherIdentity: "example/notes", version: "1.2.0", description: "Organize notes.", sha256: digest };
  const archive = new File(["catalog fixture"], "notes.zip");
  const list = vi.fn().mockRejectedValueOnce(new Error("Catalog unavailable")).mockResolvedValueOnce([listing]);
  const download = vi.fn().mockResolvedValue(archive);
  const installZip = vi.fn().mockResolvedValue({ agentPlugin: null, alreadyInstalled: false });
  const user = userEvent.setup();

  render(<AgentPluginMarketplace t={key => key} port={{ list, download }} onInstalled={vi.fn()}
    installer={{ sha256: async () => digest, installZip }} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("The marketplace could not be loaded.");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await user.click(await screen.findByRole("button", { name: "Install" }));

  expect(list).toHaveBeenCalledTimes(2);
  expect(download).toHaveBeenCalledExactlyOnceWith({ publisherIdentity: "example/notes", version: "1.2.0", sha256: digest });
  expect(installZip).toHaveBeenCalledExactlyOnceWith({ file: archive, sha256: digest });
  expect(await screen.findByRole("status")).toHaveTextContent("Plugin installed.");
});
