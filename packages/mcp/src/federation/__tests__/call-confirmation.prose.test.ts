import { describe, expect, test } from "vitest";
import { buildFederatedCallConfirmSpec } from "../approvals/index.js";
import { defaultFederationMessages } from "../messages.js";
import type { FederatedCallConfirmationRequest } from "../ports.js";

const request: FederatedCallConfirmationRequest = {
  toolId: "mcp__service__send", remoteName: "send", connectionId: "service", connectionLabel: "Service",
  arguments: {}, destructive: false, declaredAnnotations: { readOnlyHint: false },
  origin: { kind: "roster", admissionRevision: "revision-1" }, description: "Publish.",
  inputSchema: { type: "object" }, writeShapedInputs: [],
};
const rows = (args: Record<string, unknown>) => buildFederatedCallConfirmSpec(
  { request: { ...request, arguments: args }, messages: defaultFederationMessages, errorCode: "E" }).details.slice(2);

const prose = "Fresh from the orchard this week.\n\nCome and taste the first apples of the season, picked by hand.";

describe("argument text on the approval card", () => {
  test("captions, descriptions, comments and unknown prose stay open", () => {
    const args = { caption: prose, description: prose.repeat(20), comment: "Two\nlines", altText: prose, link: `https://example.org/${"a".repeat(90)}` };
    expect(rows(args)).toEqual(Object.entries(args).map(([label, value]) => ({ label, value })));
  });

  test("prose inside a structured argument gets its own open rows", () => {
    expect(rows({ post: { caption: prose, pinned: true }, comments: ["First one", "Second one"] })).toEqual([
      { label: "post.caption", value: prose }, { label: "post.pinned", value: "true" },
      { label: "comments.0", value: "First one" }, { label: "comments.1", value: "Second one" },
    ]);
  });

  test.each([
    ["query", "SELECT id, name, created_at FROM orders WHERE total > 100 ORDER BY created_at DESC LIMIT 20"],
    ["script", "echo one\necho two"],
    ["source", "const total = 1;\nif (total) {\n  run(total);\n}"],
    ["template", "<div class=\"card\">\n  <p>Hello</p>\n</div>"],
    ["payload", '{"items":[1,2,3],"note":"a long enough serialized object to need folding away"}'],
    ["file", "#!/bin/sh\nrm -rf build"],
    ["blob", "word ".repeat(2001)],
  ])("folds real code or very large data: %s", (label, value) => {
    expect(rows({ [label]: value })).toEqual([{ label, value, format: "code" }]);
  });

  test("a very large structured argument stays one folded row", () => {
    const value = { items: Array.from({ length: 800 }, (_, index) => `item number ${index}`) };
    expect(rows({ batch: value })).toEqual([{ label: "batch", value: JSON.stringify(value, null, 2), format: "code" }]);
  });
});
