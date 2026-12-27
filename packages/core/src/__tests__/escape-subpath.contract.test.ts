import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { it } from "vitest";

it("loads the published text escape entry on its own", () => {
  // A fresh Node process observes the real package export with an empty module cache.
  execFileSync(process.execPath, ["--input-type=module", "--eval", `
    import assert from "node:assert/strict";
    import { registerHooks } from "node:module";

    const loaded = [];
    const hook = registerHooks({
      load(url, context, nextLoad) {
        loaded.push(url);
        return nextLoad(url, context);
      },
    });
    const { escapeHtml } = await import("@jini-ai/core/text/escape");
    hook.deregister();

    const target = new URL("./dist/text/escape.js", import.meta.url).href;
    assert.equal(import.meta.resolve("@jini-ai/core/text/escape"), target);
    assert.deepEqual(loaded, [target]);
    assert.equal(escapeHtml({ text: "<&>" }), "&lt;&amp;&gt;");
  `], { cwd: fileURLToPath(new URL("../../", import.meta.url)) });
});
