/** Normalize a canonical public URL while preserving an optional answer fragment. */
export function canonicalUrl(value) {
  const url = new URL(value);
  // Evidence links must be navigable and must not carry credentials.
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new TypeError('Expected an HTTP(S) URL without credentials');
  }
  return url.href;
}

export function uniqueIds(rows, label) {
  const ids = new Set(rows.map(({ id }) => id));
  // A repeated identifier would make references ambiguous.
  if (ids.size !== rows.length) throw new TypeError(`Duplicate ${label} ID`);
  return ids;
}

export function requireId(ids, id, label) {
  // Catch dangling references before the document can be exported.
  if (!ids.has(id)) throw new TypeError(`Unknown ${label} ID: ${id}`);
}

export function validateEntityGraph(graph) {
  const ids = uniqueIds(graph.entities, 'entity');
  const edges = new Set();
  for (const { from, kind, to } of graph.relationships) {
    requireId(ids, from, 'entity');
    requireId(ids, to, 'entity');
    edges.add(JSON.stringify([from, kind, to]));
  }
  // Repeated edges would inflate relationship counts for consumers.
  if (edges.size !== graph.relationships.length) throw new TypeError('Duplicate relationship');
  return {
    ...graph,
    entities: graph.entities.map(entity => ({ ...entity, canonicalUrl: canonicalUrl(entity.canonicalUrl) })),
  };
}

export default {
  invoke({ input }) {
    return validateEntityGraph(input.graph);
  },
};
