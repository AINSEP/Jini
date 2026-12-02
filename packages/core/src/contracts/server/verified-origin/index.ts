export {
  type OriginScheme,
  type OriginSource,
  type VerifiedOrigin,
  InsecureOriginSourceError,
  OriginNotVerifiedError,
  createVerifiedOrigin,
  formatVerifiedOrigin,
} from "./types.js";
export type {
  VerifiedOriginRequestContext,
  RedirectTargetContext,
  EgressTargetContext,
  OriginRegistryPort,
  OriginSettingRepoPort,
} from "./ports.js";
export {
  OriginRegistry,
  hasForbiddenRawUrlCharacter,
  isSameOrigin,
  normalizeOriginCandidate,
  type NormalizedTarget,
  type OriginRegistryDeps,
} from "./origin.js";
export { InMemoryOriginSettingRepo, type OriginSettingSeed } from "./repo.memory.js";
export { isLoopbackHost } from "./loopback-host.js";
export {
  planOriginBoot,
  resolveConfiguredOrigin,
  type ConfiguredOriginRequired,
  type OriginBootRequired,
  type OriginBootPlan,
} from "./configured-origin.js";

export {
  hasControlCharacter, checkSitePathname, checkSiteRelativeTarget,
  type SitePathCheck, type SiteRelativeTargetCheck,
} from "./site-path.js";

export { composeOriginUrl } from "./compose-origin-url.js";
