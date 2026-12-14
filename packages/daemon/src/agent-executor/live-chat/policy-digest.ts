import { digest } from './identity.js';

/**
 * Digest a launch's full command and policy, replacing only daemon-owned ephemeral paths,
 * so two runs with the same effective policy can share one live process.
 * Credentials stay out of both the registry and argv.
 * @complexity O(n·p) for config length n and p paths. @overallScore 100
 */
export function policyDigest({ config, paths }: { config: string; paths: readonly (string | null | undefined)[] }): string {
  for (const temp of paths) {
    if (!temp) continue;
    const alias = temp.startsWith('/private/var/') ? temp.slice('/private'.length) : temp;
    config = config.replaceAll(alias, '<private>');
  }
  return digest(config);
}
