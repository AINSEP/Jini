import assert from "node:assert/strict";
import { test } from "vitest";
import { rewriteFormActions } from "../rewrite-actions.js";

test("BUG J-B32: rewrites UTF-8 form HTML supplied as a plain Uint8Array", () => {
  const [page] = rewriteFormActions({
    files: [{ file: "index.html", data: new TextEncoder().encode('<form action="/forms/a/submit">Café</form>') }],
    submitUrl: "https://relay.example",
  });

  assert.equal(new TextDecoder().decode(page!.data), '<form action="https://relay.example/forms/a/submit">Café</form>');
});
