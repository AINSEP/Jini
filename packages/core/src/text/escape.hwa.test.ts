import { expect, test } from "vitest";
import { escapeHtml, escapeXml } from "./index.js";

test("the shared leaf escapers preserve HTML and XML apostrophes without double escaping replacements", () => {
  const text = `&<>"' &amp; <script>日本語`;
  expect(escapeHtml({ text })).toBe("&amp;&lt;&gt;&quot;&#39; &amp;amp; &lt;script&gt;日本語");
  expect(escapeXml({ text })).toBe("&amp;&lt;&gt;&quot;&apos; &amp;amp; &lt;script&gt;日本語");
  expect(escapeHtml({ text: "" })).toBe("");
  expect(escapeXml({ text: "" })).toBe("");
});

test("empty and named options preserve the exact legacy HTML and XML output", () => {
  const text = `&<>"' &amp; <script>日本語`;
  for (const options of [{}, { entities: "named" }] as const) {
    expect(escapeHtml({ text }, options)).toBe("&amp;&lt;&gt;&quot;&#39; &amp;amp; &lt;script&gt;日本語");
    expect(escapeXml({ text }, options)).toBe("&amp;&lt;&gt;&quot;&apos; &amp;amp; &lt;script&gt;日本語");
  }
});

test.each([
  ["HTML", escapeHtml],
  ["XML", escapeXml],
] as const)("%s escaper applies context and entity style independently", (_format, escape) => {
  const text = `&<>"' &amp; 日本語`;
  expect(escape({ text }, { context: "text" })).toBe(`&amp;&lt;&gt;"' &amp;amp; 日本語`);
  expect(escape({ text }, { context: "attribute" })).toBe(`&amp;&lt;&gt;&quot;' &amp;amp; 日本語`);
  expect(escape({ text }, { entities: "decimal" })).toBe("&#38;&#60;&#62;&#34;&#39; &#38;amp; 日本語");
  expect(escape({ text }, { context: "text", entities: "decimal" })).toBe(`&#38;&#60;&#62;"' &#38;amp; 日本語`);
  expect(escape({ text }, { context: "attribute", entities: "decimal" })).toBe(`&#38;&#60;&#62;&#34;' &#38;amp; 日本語`);
});
