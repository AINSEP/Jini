import type { ConsentConfig } from '../contract.js';
import { SITE_CONSENT_TEXT_LIMITS } from './config.js';

/** Check the version first so strict parsing can report it before any other copy error. */
export function* invalidConsentCopy({ config }: { config: ConsentConfig }, _optional = {}) {
  const limits = { policyVersion: 64, ...SITE_CONSENT_TEXT_LIMITS };
  for (const field of Object.keys(limits) as (keyof typeof limits)[]) {
    const text = config[field];
    const max = limits[field];
    if (field === 'secondaryLinkLabel' && text === '') continue;
    if (typeof text !== 'string' || text.length > max || !text.trim()) yield { field, max };
  }
}
