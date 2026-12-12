/**
 * @file Synthetic, product-neutral templates and the deterministic id/clock/digest helpers a
 * preview or test binds. Nothing here reaches a network or a provider.
 */
import type { IdGenerator } from '@jini-ai/core/primitives';
import type { NotificationEventDigest, NotificationTemplateSource } from '../core/template.js';
import { NotificationTemplateError } from '../core/errors.js';

/** One synthetic template. `{{name}}` placeholders are filled from the notify variables. */
export interface SyntheticTemplate {
  readonly title: string;
  readonly body: string;
}

/** The default template set: generic account, comment and receipt copy. */
export const SYNTHETIC_NOTIFICATION_TEMPLATES: Readonly<Record<string, SyntheticTemplate>> = Object.freeze({
  welcome: Object.freeze({ title: 'Welcome', body: 'Hello {{name}}, your inbox is ready.' }),
  comment: Object.freeze({ title: 'New comment', body: '{{author}} commented on {{subject}}.' }),
  receipt: Object.freeze({ title: 'Receipt', body: 'Your order {{orderId}} was confirmed.' }),
});

/**
 * Renders `{{variable}}` placeholders. Only own properties count: an inherited `toString` is not
 * a variable, and a missing one is refused rather than rendered as a literal placeholder.
 *
 * @throws {NotificationTemplateError} naming the missing variable and template.
 * @complexity O(template length).
 */
function interpolate({ text, variables, templateId }: {
  text: string; variables: Readonly<Record<string, string>>; templateId: string;
}): string {
  return text.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => {
    const value = Object.hasOwn(variables, name) ? variables[name] : undefined;
    if (value === undefined) throw new NotificationTemplateError({ templateId, message: `Template ${templateId} needs variable ${name}.` });
    return value;
  });
}

/**
 * A template source over a fixed record. Only own keys are templates: `toString` is not one.
 * The returned source is the trusted producer's port; it is never handed to a client.
 *
 * @example
 * const templates = createSyntheticTemplateSource({ welcome: { title: 'Hi', body: 'Hello {{name}}' } });
 * @complexity O(template length) per render.
 */
export function createSyntheticTemplateSource(
  templates: Readonly<Record<string, SyntheticTemplate>> = SYNTHETIC_NOTIFICATION_TEMPLATES,
): NotificationTemplateSource {
  return {
    render({ templateId, variables }) {
      const template = Object.hasOwn(templates, templateId) ? templates[templateId] : undefined;
      if (!template) throw new NotificationTemplateError({ templateId, message: `No synthetic template ${templateId} is registered.` });
      return {
        title: interpolate({ text: template.title, variables, templateId }),
        body: interpolate({ text: template.body, variables, templateId }),
      };
    },
  };
}

/** A deterministic id generator: `prefix-1`, `prefix-2`, … */
export function createSyntheticIdGenerator(required: { prefix?: string } = {}): IdGenerator {
  const prefix = required.prefix ?? 'synthetic';
  let next = 0;
  return { newId: () => `${prefix}-${++next}` };
}

/** A clock a caller can move by hand. */
export interface SyntheticClock {
  nowMs(): number;
  advance(ms: number): void;
}

/** A clock starting at `nowMs` (default 2026-01-15T12:00:00Z) that only moves when advanced. */
export function createSyntheticClock(required: { nowMs?: number } = {}): SyntheticClock {
  let current = required.nowMs ?? Date.parse('2026-01-15T12:00:00.000Z');
  return {
    nowMs: () => current,
    advance: (ms: number) => { current += ms; },
  };
}

/**
 * A preview digest double: first-seen identity text maps to an opaque token.
 *
 * This is deliberately NOT a hash. It never stores or returns the identity text, is stable for
 * repeated input, and gives distinct tokens to distinct payloads, which is all a preview or test
 * needs. A host injects its established irreversible digest for durable storage.
 *
 * Truthfully, it is not equivalent to a production digest: the identity text is kept in this
 * process's memory for the lifetime of the instance (in `tokens`, never persisted), and only the
 * token is written to the event record. Its tokens are sequential and guessable, while a
 * production digest is fixed-width and cryptographically irreversible, so tokens must never be
 * treated as production evidence.
 */
export function createSyntheticEventDigest(): NotificationEventDigest {
  const tokens = new Map<string, string>();
  let next = 0;
  return {
    digest({ text }) {
      const known = tokens.get(text);
      if (known !== undefined) return known;
      const token = `preview-digest-${++next}`;
      tokens.set(text, token);
      return token;
    },
  };
}
