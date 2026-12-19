import { pageSummary, request } from './client.mjs';

export default {
  async invoke({ capabilities, input, signal }) {
    const { connectionRef, query, cursor, limit = 20 } = input;
    const payload = { query, start_cursor: cursor, page_size: limit, filter: { property: 'object', value: 'page' } };
    const result = await request({ capabilities, connectionRef, path: '/search', payload, signal });
    return {
      pages: result.results.map(page => ({
        ...pageSummary(page),
        title: Object.values(page.properties ?? {}).find(property => property.type === 'title')?.title
          ?.map(part => part.plain_text).join('') ?? '',
      })),
      nextCursor: result.next_cursor,
    };
  },
};
