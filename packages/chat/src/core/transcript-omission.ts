/** Keep the size notice outside role blocks so it cannot be mistaken for a message.
 * @complexity O(1) for a bounded integer count.
 */
export function transcriptOmissionMarker({ count }: { count: number }, _options = {}): string | null {
  if (count <= 0) return null;
  return `[${count} earlier ${count === 1 ? 'message' : 'messages'} omitted from this transcript to bound its size. Full history remains in the chat.]`;
}
