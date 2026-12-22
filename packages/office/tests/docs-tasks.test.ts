import { expect, it } from 'vitest';
import { fromMarkdown, showTasks, toMarkdown } from '../src/docs/transforms.js';

const markdown = '- [x] Ship it\n  - [ ] Tell **everyone**\n- [ ] Rest';

it('keeps checklist ticks from Markdown to the editor and back', () => {
  const html = fromMarkdown(markdown);
  expect(html).toContain('<ul data-type="taskList">');
  expect(html.match(/data-checked="(true|false)"/gu)).toEqual(
    ['data-checked="true"', 'data-checked="false"', 'data-checked="false"']);
  expect(html).not.toMatch(/[☒☐]/u);
  expect(toMarkdown(html)).toBe(markdown);
});

it('keeps a tick in a mixed list as a box character', () => {
  expect(fromMarkdown('- [x] done\n- plain')).toMatch(/<li>☒ +done<\/li>/u);
});

it('writes the tick into the text for Word and PDF', () => {
  const saved = '<ul data-type="taskList"><li data-type="taskItem" data-checked="true">'
    + '<label><input type="checkbox" checked="checked"><span></span></label><div><p>Done</p></div></li></ul>';
  expect(showTasks(saved)).toBe('<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><div><p>☒ Done</p></div></li></ul>');
});
