import { serializeRobots, withCrawlerRules } from "../../../seo/crawler-policy.js";
import { buildRobots } from "../../../seo/sitemap.js";
import { textDocument, withServingOrigin, type PublicSeoRawRoute } from "./seo-route-shared.js";

/** The SEO dependencies `buildRobots` reads (settings, origin registry, runtime mode, stored origin). */
export type RobotsSeoDeps = Parameters<typeof buildRobots>[0]["deps"];

/** What the host injects. */
export interface RobotsRouteDeps {
  readonly workspaceId: string;
  /** Resolves once the SEO ports are ready to read. */
  readonly seoReady: Promise<void>;
  /** The `Cache-Control` value of a successful answer. */
  readonly cacheControl: string;
  readonly crawlers?: Readonly<Record<string, "allow" | "block">>;
  readonly seoDeps: RobotsSeoDeps;
}

/**
 * `GET /robots.txt` — public, unauthenticated; the `Sitemap:` lines are on the serving origin.
 * @complexity O(r) in the policy's rules and paths.
 */
export const robotsRoute: PublicSeoRawRoute<RobotsRouteDeps> = {
  method: "get",
  path: "/robots.txt",
  requestFacts: true,
  handle: async ({ raw, deps }) => {
    await deps.seoReady;
    const policy = await buildRobots({ deps: withServingOrigin({ raw, seoDeps: deps.seoDeps }), input: { workspaceId: deps.workspaceId } }, {});
    const body = serializeRobots(deps.crawlers ? withCrawlerRules({ policy, crawlers: deps.crawlers }) : policy);
    return textDocument({ body, contentType: "text/plain", cacheControl: deps.cacheControl });
  },
};
