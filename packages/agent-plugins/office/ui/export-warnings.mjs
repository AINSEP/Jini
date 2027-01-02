/** What an export could not keep, once each. Takes the replies of the exporter and of the host's own
 * download, which may return nothing at all. */
export function exportWarnings(...replies) {
  const lists = replies.map(reply => Array.isArray(reply) ? reply : reply?.warnings).filter(Array.isArray);
  return [...new Set(lists.flat().filter(warning => typeof warning === 'string' && warning))];
}
