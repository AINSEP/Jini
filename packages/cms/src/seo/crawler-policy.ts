import type { RobotsPolicy, RobotsRule } from "./types.js";

function lineValue(value: string): string {
  if (/\p{Cc}|[\u2028\u2029#]/u.test(value)) throw new Error("Invalid robots directive value");
  return value;
}

function group(rule: RobotsRule): string[] {
  const lines = ["User-agent: " + lineValue(rule.userAgent)];
  for (const path of rule.allow ?? []) lines.push("Allow: " + lineValue(path));
  for (const path of rule.disallow ?? []) lines.push("Disallow: " + lineValue(path));
  return [...lines, ""];
}

/** Replace every matching group together because crawlers merge repeated groups. */
export function withCrawlerRules({ policy, crawlers }: {
  policy: RobotsPolicy;
  crawlers: Readonly<Record<string, "allow" | "block">>;
}): RobotsPolicy {
  const replacements = new Map<string, RobotsRule>();
  for (const [userAgent, action] of Object.entries(crawlers)) {
    const key = userAgent.toLowerCase();
    if (!/^[a-zA-Z_-]+$/.test(userAgent) || replacements.has(key)) throw new Error("Invalid or duplicate crawler name");
    if (action !== "allow" && action !== "block") throw new Error("Invalid crawler action");
    replacements.set(key, action === "allow" ? { userAgent, allow: ["/"] } : { userAgent, disallow: ["/"] });
  }
  const retained = policy.rules.filter(rule => !replacements.has(rule.userAgent.trim().toLowerCase()));
  return { ...policy, rules: [...retained, ...replacements.values()] };
}

export function serializeRobots(policy: RobotsPolicy): string {
  const lines = policy.rules.flatMap(group);
  for (const url of policy.sitemapUrls) lines.push("Sitemap: " + lineValue(url));
  return lines.length ? lines.join("\n") + "\n" : "";
}
