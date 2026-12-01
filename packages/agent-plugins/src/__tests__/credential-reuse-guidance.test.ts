import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';

const keyProviders = [
  'vercel', 'github-pages', 'netlify', 'cloudflare', 's3-compatible', 'fly',
  'github', 'render', 'railway', 'meilisearch', 'resend', 'posthog', 'sentry',
  'opentelemetry', 'supabase', 'google-login', 'google-workspace', 'commerce',
];

// owner decision 2026-11-30: reuse comes first, with host-provided capabilities keeping plugins portable.
it.each(keyProviders)('%s shows the reuse picker before requesting a new key', async (provider) => {
  const skill = await readFile(new URL(`../../${provider}/skills/${provider}/SKILL.md`, import.meta.url), 'utf8');
  const prose = skill.replace(/\s+/g, ' ');
  expect(prose).toContain('When a task needs a saved key and no key is saved for this site, call the host-provided saved-key reuse picker FIRST.');
  expect(prose).toContain('Its picker lists Shared Keys and keys saved on other sites and includes **Enter a new key**.');
  expect(prose).toContain('Open the secure connection card directly only if the host-provided saved-key reuse picker is unavailable.');
  expect(prose).toContain('Never tell the person to create a new token before they have seen the picker.');
  expect(prose).toContain('Give key-creation steps only after they choose **Enter a new key**, or if the picker tool is unavailable.');
  expect(prose).not.toContain('Open the plugin card above.');
});

// owner decision 2026-11-30: missing-token recovery uses the same portable reuse-first capability.
it.each(['vercel', 'github-pages', 'netlify'])('%s missing-token error points to reuse first', async (provider) => {
  const skill = await readFile(new URL(`../../${provider}/skills/${provider}/SKILL.md`, import.meta.url), 'utf8');
  const row = skill.split('\n').find(line => line.includes('No token in the saved credential.'));
  expect(row).toContain('Call the host-provided saved-key reuse picker FIRST (Shared Keys, other sites, or **Enter a new key**); open the secure connection card directly only if the picker tool is unavailable.');
});
