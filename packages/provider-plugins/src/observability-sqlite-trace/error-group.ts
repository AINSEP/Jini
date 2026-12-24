import { createHash } from 'node:crypto';
import { errorGroup as groupOf, type GroupFacts } from '@jini-ai/core/errors/group';

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Also how a reader groups an error that was stored with no facts. */
export function errorGroup(facts: GroupFacts) {
  return groupOf(facts, { sha256Hex });
}
