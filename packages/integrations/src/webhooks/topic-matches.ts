import type { WebhookTopic } from "./types.js";

/** Trailing .* matches an entity's actions; bare * requires owner authorization at ingress.
 * Empty topic lists match nothing. Keep the dot so an entity prefix cannot match another entity.
 * @complexity O(subscribedTopics) comparisons over the subscription's topic list.
 */
export function topicMatches({ subscribedTopics, topic }: { subscribedTopics: readonly WebhookTopic[]; topic: WebhookTopic }): boolean {
  return subscribedTopics.some((pattern) => {
    if (pattern === "*") return true;
    if (pattern === topic) return true;
    if (pattern.endsWith(".*")) return topic.startsWith(pattern.slice(0, -1));
    return false;
  });
}
