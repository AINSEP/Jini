// Scan additions: exact region expectations now include tag/outer offsets. Comment/script examples
// intentionally succeed after the binding review raw-mention fix; all other strict refusals remain.
import { defaultTreeAdapter, html as parse5Html, parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createParse5RegionParser, scanHtmlRegions } from "../parse5-region-parser.js";

// Real parse5 handles ordinary fixtures; only location-defense cases replace its tree output.
vi.mock("parse5", async (importOriginal) => {
  const actual = await importOriginal<typeof import("parse5")>();
  return { ...actual, parseFragment: vi.fn(actual.parseFragment) };
});

afterEach(() => vi.mocked(parseFragment).mockReset());

function expectRejected(
  { html, reason }: { readonly html: string; readonly reason: string },
  _options: Record<string, never> = {},
): void {
  const parser = createParse5RegionParser();
  expect(() => parser.findRegions({ html })).toThrow(new Error(reason));
  expect(parser.checkWellFormed({ html })).toEqual({ ok: false, reason });
}

describe("L189 — region analysis characterization", () => {
  test.each(["", "text<!-- comment --><div>untagged<span>child</span></div>"])(
    "returns an empty list and accepts a fragment with no handle: %j",
    (html) => {
      const parser = createParse5RegionParser();
      expect(parser.findRegions({ html })).toEqual([]);
      expect(parser.checkWellFormed({ html })).toEqual({ ok: true });
    },
  );

  test.each([
    { attributes: "", metadata: {} },
    { attributes: ' data-agent-role="region"', metadata: { role: "region" } },
    { attributes: ' data-agent-label="Hero"', metadata: { label: "Hero" } },
    { attributes: ' data-agent-role="" data-agent-label=""', metadata: { role: "", label: "" } },
    { attributes: ' data-agent-role="region" data-agent-label="Hero"', metadata: { role: "region", label: "Hero" } },
  ])("preserves metadata presence and empty values: $attributes", ({ attributes, metadata }) => {
    const parser = createParse5RegionParser();
    const html = `<section data-agent-element="hero"${attributes}>😀&amp;</section>`;
    const innerStart = html.indexOf("😀");
    expect(parser.findRegions({ html })).toEqual([
      { handle: "hero", tag: "section", start: 0, end: html.length, innerStart, innerEnd: innerStart + "😀&amp;".length, ...metadata },
    ]);
    expect(parser.checkWellFormed({ html })).toEqual({ ok: true });
  });

  test("walks nested template content and preserves duplicate, invalid and empty handles", () => {
    const parser = createParse5RegionParser();
    const html = '<template data-agent-element="outer"><div data-agent-element="dup">A</div>' +
      '<template><span data-agent-element="dup">B</span></template></template>' +
      '<div data-agent-element="Not Valid!">C</div><div data-agent-element="">D</div>';
    const regions = parser.findRegions({ html });
    expect(regions.map((region) => ({ handle: region.handle, content: html.slice(region.innerStart, region.innerEnd) })))
      .toEqual([
        { handle: "outer", content: '<div data-agent-element="dup">A</div><template><span data-agent-element="dup">B</span></template>' },
        { handle: "dup", content: "A" },
        { handle: "dup", content: "B" },
        { handle: "Not Valid!", content: "C" },
        { handle: "", content: "D" },
      ]);
    expect(parser.checkWellFormed({ html })).toEqual({ ok: true });
  });

  test("reports an empty-valued bare handle attribute even though the raw scan counts no assignment", () => {
    const parser = createParse5RegionParser();
    const html = "<div data-agent-element>x</div>";
    const innerStart = html.indexOf(">") + 1;
    expect(parser.findRegions({ html })).toEqual([{ handle: "", tag: "div", start: 0, end: html.length, innerStart, innerEnd: innerStart + 1 }]);
    expect(parser.checkWellFormed({ html })).toEqual({ ok: true });
  });

  test.each([
    '<div DATA-AGENT-ELEMENT = "hero">x</div>',
    "<div data-agent-element='hero'>x</div>",
    "<div data-agent-element=hero>x</div>",
  ])("matches raw attributes regardless of case, spacing and quoting: %s", (html) => {
    const parser = createParse5RegionParser();
    const innerStart = html.indexOf(">") + 1;
    expect(parser.findRegions({ html })).toEqual([{ handle: "hero", tag: "div", start: 0, end: html.length, innerStart, innerEnd: innerStart + 1 }]);
    expect(parser.checkWellFormed({ html })).toEqual({ ok: true });
  });

  test("refuses a tagged void element with its specific diagnostic", () => {
    expectRejected({
      html: '<img data-agent-element="pic">',
      reason: '"pic" tags a <img> element, which is void and has no inner content — void elements cannot be a data-agent-element region',
    });
  });

  test("keeps the first location problem ahead of later tagged nodes, raw mismatch and parse errors", () => {
    expectRejected({
      html: '<div data-agent-element="good">ok</div><img data-agent-element="first">' +
        '<br data-agent-element="later"><span>untagged</span><div data-agent-element="last">ok</div id="oops">' +
        '<!-- data-agent-element="example" -->',
      reason: '"first" tags a <img> element, which is void and has no inner content — void elements cannot be a data-agent-element region',
    });
  });

  test("refuses an unclosed tagged container with its boundary diagnostic", () => {
    expectRejected({
      html: '<div data-agent-element="hero">unclosed',
      reason: 'a "data-agent-element" region ("hero") has no closing tag the parser could ' +
        "locate — its content boundaries cannot be determined safely. Close the tag explicitly.",
    });
  });

  test("refuses a dropped table-only region even after an otherwise valid region", () => {
    expectRejected({
      html: '<div data-agent-element="good">ok</div><td data-agent-element="lost">bad</td>',
      reason: "the source mentions data-agent-element 2 time(s) but only 1 could be located in the parsed document — the parser's error-recovery " +
        "rules likely dropped one entirely (a common cause: a table-only tag, such as <td>, used " +
        "outside a <table>). Rewrite the document so every tagged element sits in ordinary, " +
        "non-table-recovery document structure.",
    });
  });

  test.each([
    '<!-- data-agent-element="example" -->',
    '<script>const example = \'data-agent-element="example"\';</script>',
  ])("ignores a raw attribute example without a tagged element: %s", (html) => {
    // The old conservative false positive broke reads of pages containing authoring examples.
    // parse5 locations now blank comments/script text before checking for genuinely dropped nodes.
    const parser = createParse5RegionParser();
    expect(parser.findRegions({ html })).toEqual([]);
    expect(parser.checkWellFormed({ html })).toEqual({ ok: true });
  });

  test("findRegions still returns located regions when checkWellFormed reports a parse error", () => {
    const parser = createParse5RegionParser();
    const html = '<div data-agent-element="hero">hi</div id="oops">';
    expect(parser.findRegions({ html })).toEqual([{ handle: "hero", tag: "div", start: 0, end: html.length, innerStart: 31, innerEnd: 33 }]);
    expect(parser.checkWellFormed({ html })).toEqual({
      ok: false,
      reason: "the document does not parse cleanly: end tag with attributes near character 48",
    });
  });

  test.each(["null", "undefined", "missing start tag"] as const)(
    "refuses a parser-provided tagged element with %s location",
    (kind) => {
      // These are legal shapes in parse5's public tree types, not a claim about a recovery fixture.
      const fragment = defaultTreeAdapter.createDocumentFragment();
      const element = defaultTreeAdapter.createElement("div", parse5Html.NS.HTML, [
        { name: "data-agent-element", value: "lost" },
      ]);
      const location: DefaultTreeAdapterTypes.Element["sourceCodeLocation"] = {
        startLine: 1, startCol: 1, startOffset: 0, endLine: 1, endCol: 1, endOffset: 0,
      };
      if (kind === "null") element.sourceCodeLocation = null;
      if (kind === "missing start tag") element.sourceCodeLocation = location;
      defaultTreeAdapter.appendChild(fragment, element);
      vi.mocked(parseFragment).mockReturnValueOnce(fragment).mockReturnValueOnce(fragment);

      expectRejected({
        html: '<div data-agent-element="lost"></div>',
        reason: 'a "data-agent-element" region ("lost") could not be located in the document — ' +
          "the parser's error-recovery rules likely dropped or repositioned it. Rewrite the document " +
          "so this element is reachable in ordinary document structure (for example, not a table-only " +
          "tag used outside a <table>).",
      });
    },
  );

  test("keeps distinct unlocated regions visible for diagnosis without treating their sentinel offsets as a clone", () => {
    const fragment = defaultTreeAdapter.createDocumentFragment();
    const html = '<div data-agent-element="summary"></div><aside data-agent-element="notes"></aside>';
    for (const [tag, handle] of [["div", "summary"], ["aside", "notes"]] as const) {
      defaultTreeAdapter.appendChild(fragment, defaultTreeAdapter.createElement(tag, parse5Html.NS.HTML, [
        { name: "data-agent-element", value: handle },
      ]));
    }
    vi.mocked(parseFragment).mockReturnValueOnce(fragment);
    const scan = scanHtmlRegions({ html });
    expect(scan.regions.map(region => [region.handle, region.tag, region.start, region.end])).toEqual([
      ["summary", "div", -1, -1], ["notes", "aside", -1, -1],
    ]);
    expect(scan.regions.map(region => region.problem)).toEqual([
      expect.stringContaining('region ("summary") could not be located'),
      expect.stringContaining('region ("notes") could not be located'),
    ]);
    expect(scan.documentProblem).toBeUndefined();
  });

  test("located parser clones still form one unsafe region with an explicit split-element diagnostic", () => {
    const fragment = defaultTreeAdapter.createDocumentFragment();
    const html = '<b data-agent-element="split">A</b>';
    // parse5's adapter can return clones sharing an authored start tag. Complete locations do
    // not make that shared address safe; this exercises the existing parser-output seam.
    const location = { startLine: 1, startCol: 1, startOffset: 0, endLine: 1, endCol: 36, endOffset: 35 };
    for (let copy = 0; copy < 2; copy += 1) {
      const element = defaultTreeAdapter.createElement("b", parse5Html.NS.HTML, [
        { name: "data-agent-element", value: "split" },
      ]);
      element.sourceCodeLocation = { ...location,
        startTag: { ...location, endCol: 31, endOffset: 30 },
        endTag: { ...location, startCol: 32, startOffset: 31 },
      };
      defaultTreeAdapter.appendChild(fragment, element);
    }
    vi.mocked(parseFragment).mockReturnValueOnce(fragment).mockReturnValueOnce(fragment).mockReturnValueOnce(fragment);
    const reason = '"split" tags an element the parser had to split while ' +
      "recovering misnested or unclosed tags — its content boundaries cannot be determined safely. " +
      "Close the tag explicitly, inside the element that contains it.";
    expect(scanHtmlRegions({ html }).regions).toEqual([
      { handle: "split", tag: "b", start: 0, end: 35, innerStart: 30, innerEnd: 31, problem: reason },
    ]);
    expectRejected({ html, reason });
  });
});
