// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import type { ChangeEvent } from "react";
import { expect, it, vi } from "vitest";
import type { FolderZipPort } from "../../../shell/components/InstallTabCard/use-folder-upload.hooks.js";
import { useAgentPluginInstall } from "../hooks/use-agent-plugin-install.hooks.js";
import { usePluginInstall } from "../hooks/use-plugin-install.hooks.js";
import { makeRules } from "./plugin-rules-fixture.js";

class ApiError extends Error {
  readonly status = 400;
  readonly code = "toString";
}

it("BUG J-B17: treats a code matching an inherited key as an unknown code", async () => {
  const unexpected = async () => { throw new Error("unexpected operation"); };
  const refuse = async () => { throw new ApiError("Bad package"); };
  const folderZip: FolderZipPort = {
    FOLDER_EMPTY: "Empty folder", FOLDER_UNREADABLE: "Unreadable folder",
    FolderZipError: class extends Error { readonly reason = "empty"; }, zipFolderFiles: unexpected,
  };
  const shared = { folderZip, t: (key: string) => key, isApiError: (error: unknown): error is ApiError => error instanceof ApiError, rules: makeRules() };
  const file = new File(["zip"], "demo.zip");
  const preview = vi.fn(refuse);
  const installZip = vi.fn(refuse);
  const { result } = renderHook(() => ({
    site: usePluginInstall({ ...shared, port: { preview, install: unexpected }, onInstalled: unexpected }),
    agent: useAgentPluginInstall({ ...shared, productName: "Acme", port: { sha256: async () => "a".repeat(64), installZip }, onInstalled: () => {} }),
  }));
  act(() => {
    result.current.site.setFolder({ value: "/demo" });
    result.current.agent.onFileChange({ target: { files: [file] } } as unknown as ChangeEvent<HTMLInputElement>);
  });
  await act(async () => { await result.current.site.review(); result.current.agent.install(); });
  expect(preview).toHaveBeenCalledExactlyOnceWith({ source: { kind: "folder", path: "/demo" }, replace: false });
  expect(installZip).toHaveBeenCalledExactlyOnceWith({ file, sha256: "a".repeat(64), replace: false });
  // An unknown code shows the server's own words for a site plugin, and the status copy for an agent plugin follows the same rule. An inherited key is unknown.
  expect([result.current.site.error, result.current.agent.error]).toEqual([
    "Bad package (toString)",
    "Bad package (toString)",
  ]);
});
