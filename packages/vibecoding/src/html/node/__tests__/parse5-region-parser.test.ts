import { createParse5RegionParser } from "../parse5-region-parser.js";
import { describe, expect, test } from "vitest";
import { AGENT_ELEMENT_ATTRIBUTE } from "@jini-ai/core/agent-handles";
import { locateRegion, replaceRegionInner } from "../../index.js";
import { scanHtmlRegions } from "../parse5-region-parser.js";

describe("scanHtmlRegions — well-formed input", () => {
  test("reports each tagged region in document order, with correct inner offsets", () => {
    const html =
      '<section data-agent-element="hero" data-agent-role="region" data-agent-label="Hero">OLD HERO</section>' +
      '<section data-agent-element="pricing" data-agent-role="region">OLD PRICING</section>';
    const regions = scanHtmlRegions({ html }).regions;
    expect(regions).toHaveLength(2);
    expect(regions[0]).toEqual({
      handle: "hero", tag: "section", start: 0,
      end: html.indexOf("</section>") + "</section>".length,
      role: "region", label: "Hero", innerStart: html.indexOf("OLD HERO"),
      innerEnd: html.indexOf("OLD HERO") + "OLD HERO".length,
    });
    expect(regions[1]).toEqual({
      handle: "pricing", tag: "section", start: html.indexOf('<section data-agent-element="pricing"'),
      end: html.length, role: "region", innerStart: html.indexOf("OLD PRICING"),
      innerEnd: html.indexOf("OLD PRICING") + "OLD PRICING".length,
    });
    expect(html.slice(regions[0]!.innerStart, regions[0]!.innerEnd)).toBe("OLD HERO");
    expect(html.slice(regions[1]!.innerStart, regions[1]!.innerEnd)).toBe("OLD PRICING");
  });

  test("a tagged div directly inside a table retains its source location after foster parenting", () => {
    const html = '<table><div data-agent-element="ftr">foster me</div><tr><td>cell</td></tr></table>';
    const regions = scanHtmlRegions({ html }).regions;
    expect(regions).toHaveLength(1);
    expect(regions[0]!.handle).toBe("ftr");
    expect(html.slice(regions[0]!.innerStart, regions[0]!.innerEnd)).toBe("foster me");
  });
});

describe("duplicates and legacy handles are surfaced, never filtered", () => {
  test("a handle appearing twice is reported twice, not deduplicated", () => {
    const html = '<div data-agent-element="dup">A</div><div data-agent-element="dup">B</div>';
    const scan = scanHtmlRegions({ html });
    expect(scan.regions.map(r => r.handle)).toEqual(["dup", "dup"]);
    expect(locateRegion({ scan, handle: "dup" })).toEqual({ problem: { kind: "ambiguous", count: 2 } });
  });

  test("a handle violating the agentic grammar (uppercase, spaces) is still reported", () => {
    const html = '<div data-agent-element="Not Valid!">x</div>';
    const regions = scanHtmlRegions({ html }).regions;
    expect(regions).toHaveLength(1);
    expect(regions[0]!.handle).toBe("Not Valid!");
  });
});

test("replacing region content preserves every byte outside it", () => {
  const html = "<!-- an author's comment -->" +
    '<section data-agent-element="hero" data-agent-label="Hero">OLD HERO</section>' +
    '<section data-agent-element="pricing">OLD PRICING</section>';
  const found = locateRegion({ scan: scanHtmlRegions({ html }), handle: "hero" });
  if (!("region" in found)) throw new Error("fixture region missing");
  const after = replaceRegionInner({ html, region: found.region, fragment: "<h1>NEW</h1>" });
  expect(after).toBe(html.replace("OLD HERO", "<h1>NEW</h1>"));
  expect(after).toContain("<!-- an author's comment -->");
  expect(after).toContain('data-agent-label="Hero"');
  expect(after).toContain("OLD PRICING");
  expect(after).toContain("<h1>NEW</h1>");
  expect(after).not.toContain("OLD HERO");
});

describe("parse diagnostics", () => {
  test("a genuinely well-formed fragment has no diagnostics", () => {
    const scan = scanHtmlRegions({ html: '<div data-agent-element="hero">hi</div>' });
    expect(scan.parseErrorReasons).toEqual([]);
    expect(scan.documentProblem).toBeUndefined();
    expect(scan.regions.map(r => r.problem)).toEqual([undefined]);
  });

  test("surfaces parse5's own parse-error stream, phrased for the model", () => {
    const scan = scanHtmlRegions({ html: '<div data-agent-element="hero">hi</div id="oops">' });
    expect(scan.parseErrorReasons).toEqual(["end tag with attributes near character 48"]);
  });

  test("silent recovery of an untagged sibling leaves an explicitly closed tagged li safe", () => {
    const scan = scanHtmlRegions({ html: '<ul><li>first<li data-agent-element="second">second</li></ul>' });
    expect(scan.parseErrorReasons).toEqual([]);
    expect(scan.documentProblem).toBeUndefined();
    expect(scan.regions.map(r => r.problem)).toEqual([undefined]);
  });
});

describe("a tagged element the parser could not reliably locate must never be silently dropped", () => {
  test("a tagged td outside a table is reported as a dropped-source diagnostic", () => {
    const html = '<div><td data-agent-element="stray-td">no table here</td></div>';
    const scan = scanHtmlRegions({ html });
    expect(scan.regions).toEqual([]);
    expect(scan.documentProblem).toMatch(/could not be located|dropped/i);
    expect(locateRegion({ scan, handle: "stray-td" })).toEqual({ problem: { kind: "absent", available: [] } });
  });

  test("an unclosed tagged element stays visible with an unsafe-boundary diagnostic", () => {
    const html = '<div data-agent-element="hero">unclosed content, no closing tag anywhere';
    const scan = scanHtmlRegions({ html });
    expect(scan.regions[0]?.problem).toMatch(/hero/);
    expect(locateRegion({ scan, handle: "hero" })).toEqual({ problem: { kind: "not-replaceable", tag: "div" } });
  });

  test("a tagged void element names the void-element cause and cannot be edited", () => {
    const html = '<img data-agent-element="pic" data-agent-role="region" src="x.png">';
    const scan = scanHtmlRegions({ html });
    expect(scan.regions[0]?.problem).toMatch(/void/i);
    expect(locateRegion({ scan, handle: "pic" })).toEqual({ problem: { kind: "not-replaceable", tag: "img" } });
  });

  test("an adoption-agency clone of a misnested formatting element is unsafe", () => {
    const html = '<b><i data-agent-element="misnest">text</b>more</i>';
    const scan = scanHtmlRegions({ html });
    expect(scan.regions[0]?.problem).toBe('a "data-agent-element" region ("misnest") has no closing tag the parser could locate — its content boundaries cannot be determined safely. Close the tag explicitly.');
    expect(locateRegion({ scan, handle: "misnest" })).toEqual({ problem: { kind: "not-replaceable", tag: "i" } });
  });

  test("a dropped handle is diagnosed even after a safely located region", () => {
    const html = '<section data-agent-element="hero">fine</section>' +
      '<div><td data-agent-element="stray-td">dropped</td></div>';
    const scan = scanHtmlRegions({ html });
    expect(scan.regions.map(r => r.handle)).toEqual(["hero"]);
    expect(scan.documentProblem).toBe("the source mentions data-agent-element 2 time(s) but only 1 could be located in the parsed document — the parser's error-recovery rules likely dropped one entirely (a common cause: a table-only tag, such as <td>, used outside a <table>). Rewrite the document so every tagged element sits in ordinary, non-table-recovery document structure.");
  });
});

describe("CIC-2 — a tagged element the parser could not reliably locate must never be silently dropped", () => {
  test(
    "REACHABLE (confirmed empirically): a tagged <td> outside a <table> is dropped by the HTML5 " +
      "table-tag recovery rule — findRegions throws rather than silently omitting it",
    () => {
      const parser = createParse5RegionParser();
      const html = '<div><td data-agent-element="stray-td">no table here</td></div>';

      expect(() => parser.findRegions({ html })).toThrow(/stray-td|could not be located|dropped/i);
    }
  );

  test("the same stray-<td> document is also refused by checkWellFormed, never silently passed", () => {
    const parser = createParse5RegionParser();
    const html = '<div><td data-agent-element="stray-td">no table here</td></div>';

    const result = parser.checkWellFormed({ html });

    expect(result?.ok).toBe(false);
  });

  test("a section wrapper with an explicit close remains safe", () => {
    const html = '<ul><li><section data-agent-element="safe">content</section></li></ul>';
    const scan = scanHtmlRegions({ html });
    expect(scan.regions).toHaveLength(1);
    expect(scan.parseErrorReasons).toEqual([]);
    expect(scan.documentProblem).toBeUndefined();
    expect(scan.regions[0]?.problem).toBeUndefined();
    expect(locateRegion({ scan, handle: "safe" })).toEqual({ region: scan.regions[0] });
  });
});

test(`a well-formed ${AGENT_ELEMENT_ATTRIBUTE} mention has no dropped-source diagnostic`, () => {
  const html = `<div ${AGENT_ELEMENT_ATTRIBUTE}="hero">fine, one occurrence, one located element</div>`;
  expect(scanHtmlRegions({ html }).documentProblem).toBeUndefined();
});
