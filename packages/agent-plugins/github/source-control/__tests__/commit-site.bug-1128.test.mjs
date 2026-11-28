import assert from "node:assert/strict";
import test from "node:test";
import { normalizeRepositoryFolder, prefixRepositoryPath, repositoryPathContained } from "@jini-ai/devops/source-control";
import { createSiteCommitter } from "../commit-site.mjs";

test("BUG J-B22: falls back to status text when GitHub sends a null refusal body", async () => {
  const calls = [];
  const commit = createSiteCommitter({
    repositoryPaths: { normalizeFolder: normalizeRepositoryFolder, prefixPath: prefixRepositoryPath, contains: repositoryPathContained },
    async fetch(url, init) {
      calls.push({ url, method: init.method ?? "GET" });
      return new Response("null", { status: 403 });
    },
    redirectGuardInit: init => init,
    assertNotRedirected: () => {},
    isRedirectRefusal: () => false,
  });
  assert.deepEqual(await commit({ token: "tok-a", owner: "octo", repo: "demo", branch: "main", commitMessage: "m", files: [{ path: "index.html", data: "Hi" }] }), {
    ok: false, code: "provider-error", message: "GitHub repository lookup failed (403).",
  });
  assert.deepEqual(calls, [{ url: "https://api.github.com/repos/octo/demo", method: "GET" }]);
});
