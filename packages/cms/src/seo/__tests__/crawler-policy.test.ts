import { expect, test } from "vitest";
import { serializeRobots, withCrawlerRules } from "../crawler-policy.js";

const policy = { rules: [{ userAgent: "*" }, { userAgent: "bot", allow: ["/"] }], sitemapUrls: ["/map.xml"] };
test("replace named groups without changing defaults", () => {
  expect(serializeRobots(withCrawlerRules({ policy, crawlers: { Bot: "block", Indexer: "allow" } })))
    .toBe("User-agent: *\n\nUser-agent: Bot\nDisallow: /\n\nUser-agent: Indexer\nAllow: /\n\nSitemap: /map.xml\n");
  expect(policy.rules[1]?.allow).toEqual(["/"]);
});
test("reject ambiguous names and multiline directives", () => {
  for (const key of ["*", "bad name", "Bot\n"]) {
    expect(() => withCrawlerRules({ policy, crawlers: { [key]: "block" } })).toThrow();
  }
  expect(() => serializeRobots({ ...policy, sitemapUrls: ["x\rAllow: /"] })).toThrow();
});
