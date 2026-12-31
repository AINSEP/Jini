import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { test } from "vitest";
import { renderBareDocument, renderDocumentShell } from "../document-shell.js";
import { injectExtraHeadIntoStaticPage, insertBeforeUncommentedTag } from "../html.js";
import { serializeHeadElements } from "../page-head.js";

const page = { title: "Fallback", body: "<main>Welcome</main>" };
const title = "مرحبا 🐬";
const extraHead = serializeHeadElements({ elements: [{ kind: "title", text: title, priority: 100 }] });

function assertTitle(html: string, expected: string) {
  const document = new JSDOM(html).window.document;
  assert.equal(document.title, expected);
  assert.equal(document.head.querySelectorAll("title").length, 1);
  assert.equal(document.querySelector("main")?.textContent, "Welcome");
}

test("page metadata replaces a localized theme title without changing the body", () => {
  const html = '<head><title lang="en">Theme</title></head>' + page.body;
  assertTitle(injectExtraHeadIntoStaticPage({ html, extraHead }), title);
});

test("a drawing's accessible title survives page metadata injection", () => {
  const html = "<head></head>" + page.body + "<svg><title>Chart</title></svg>";
  const result = injectExtraHeadIntoStaticPage({ html, extraHead });
  assertTitle(result, title);
  assert.ok(result.endsWith("<svg><title>Chart</title></svg>"));
});

for (const render of [renderBareDocument, renderDocumentShell]) {
  test(render.name + " recognizes an attributed title", () => {
    assertTitle(render(page, { extraHead: '<TITLE lang="ar">' + title + "</TITLE>" }), title);
  });
  test(render.name + " keeps a fallback when only a comment mentions a title", () => {
    assertTitle(render(page, { extraHead: "<!-- <title> goes here -->" }), "Fallback");
  });
}

test("a static page keeps its title when the supplied head contains only a comment", () => {
  const html = "<head><title>Theme</title></head>" + page.body;
  assertTitle(injectExtraHeadIntoStaticPage({ html, extraHead: "<!-- <title> goes here -->" }), "Theme");
});

test("a static template without a head closing tag keeps its original title when injection cannot run", () => {
  const html = "<head><title>Theme</title><body>" + page.body;
  assert.equal(injectExtraHeadIntoStaticPage({ html, extraHead }), html);
});

test("a script mentioning head markup is left intact when publishing a new page title", () => {
  const script = '<script type="application/json">{"example":"</head>"}</script>';
  const html = "<head>" + script + "<title>Theme</title></head>" + page.body;
  const result = injectExtraHeadIntoStaticPage({ html, extraHead });
  assertTitle(result, title);
  assert.ok(result.includes(script));
});

test.each(["head", "body"] as const)("insert content at the real closing %s tag after a script", tag => {
  const script = '<script type="application/json">{"example":"</' + tag + '>"}</script>';
  const start = "<" + tag + ">" + script;
  const end = "</" + tag + ">";
  const markup = "<!-- host -->";
  assert.equal(insertBeforeUncommentedTag({ html: start + end, tag, markup }), start + markup + end);
});
