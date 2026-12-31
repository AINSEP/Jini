import { expect, it } from "vitest";
import { substituteHtmlEmbeds } from "../../html/html-embeds.js";

function render(tag: string, type: string, resolve: Parameters<typeof substituteHtmlEmbeds>[0]["resolve"]) {
  const html = `<${tag} data-embed-config='{"type":"${type}","id":"sample"}'><em>Author</em></${tag}>`;
  return substituteHtmlEmbeds({ html, resolve }, { keepInner: true });
}

it("retains the fallback on empty, absent and failed resolution", () => {
  expect.soft(render("div", "widget", () => "")).toContain("<em>Author</em>");
  expect.soft(render("div", "widget", () => undefined)).toContain("<em>Author</em>");
  expect(render("div", "widget", () => { throw new Error("unavailable"); })).toContain("<em>Author</em>");
});

it("can retain authored content alongside media and plugin output", () => {
  expect.soft(render("video", "media", () => "<video></video>")).toContain("<em>Author</em>");
  expect(render("div", "plugin", () => ({ plugin: "demo", component: "card", version: 1, consent: "necessary", html: "<b>OK</b>" })))
    .toContain("<em>Author</em><b>OK</b>");
});

it("avoids nesting forms and keeps list items in lists", () => {
  expect.soft(render("form", "widget", () => "<form>OK</form>")).toBe("<em>Author</em><form>OK</form>");
  expect(render("li", "widget", () => "<li>OK</li>")).toBe("<li><em>Author</em></li><li>OK</li>");
});

it("keeps fallback in a surrounding form and keeps resolved list items directly in their list", () => {
  const marker = `<div data-embed-config='{"type":"widget","id":"sample"}'>Help</div>`;
  const embed = (html: string, result: string) => substituteHtmlEmbeds({ html, resolve: () => result }, { keepInner: true });
  expect.soft(embed(`<form><section>${marker}</section></form>`, "<form>OK</form>"))
    .toBe("<form><section><div>Help</div></section></form>");
  expect.soft(embed(`<ul>${marker}</ul>`, "<li>OK</li>")).toBe("<ul><li><div>Help</div></li><li>OK</li></ul>");
  expect.soft(embed(marker.replace("Help", ""), "<li>OK</li>")).toBe("<ul><li>OK</li></ul>");
});

it("keeps media fallback on an empty resolution even without requesting adjacent output", () => {
  const html = `<video data-embed-config='{"type":"media","id":"sample"}'>Backup</video>`;
  expect(substituteHtmlEmbeds({ html, resolve: () => "" })).toContain("Backup");
});
