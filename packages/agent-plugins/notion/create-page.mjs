import { pageSummary, request } from './client.mjs';

const richText = content => [{ type: 'text', text: { content } }];

export default {
  describeAffectedResources({ input }) {
    return [`Create “${input.title.slice(0, 180)}” under page ${input.parentPageId}`];
  },
  async invoke({ capabilities, input, signal }) {
    const { connectionRef, parentPageId, title, text } = input;
    const payload = {
      parent: { type: 'page_id', page_id: parentPageId },
      properties: { title: { type: 'title', title: richText(title) } },
      children: text === undefined ? undefined : [{ type: 'paragraph', paragraph: { rich_text: richText(text) } }],
    };
    const page = await request({ capabilities, connectionRef, path: '/pages', payload, signal });
    return pageSummary(page);
  },
};
