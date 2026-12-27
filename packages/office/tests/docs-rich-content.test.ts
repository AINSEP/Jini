import { describe, expect, it } from 'vitest';
import { allowedEmbed } from '../src/docs/embeds.js';
import { fallbackHtml } from '../src/docs/fallbacks.js';
import { patchDocument, readDocument } from '../src/docs/patches.js';
import { cleanDocument, toMarkdown } from '../src/docs/transforms.js';

const video = '<div data-youtube-video><iframe src="https://www.youtube.com/watch?v=dQw4w9WgXcQ" onload="x()"></iframe></div>';
const rich = '<details open><summary>More</summary><div data-type="detailsContent"><p>Hidden</p></div></details>'
  + '<p>Area <span data-type="inline-math" data-latex="\\pi r^2"></span> by <span data-type="mention" data-id="a" data-label="Ada">@Ada</span></p>'
  + '<div data-type="block-math" data-latex="a_1 + b"></div>' + video
  + '<audio src="https://media.example.com/a.mp3" controls></audio><pre><code class="language-js">let a = 1;</code></pre>';

describe('embeds', () => {
  it('rewrites a YouTube address to the no-cookie player', () => {
    expect(allowedEmbed('https://youtu.be/dQw4w9WgXcQ')?.src).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  });

  it('gives a Twitch player the parent domain', () => {
    expect(allowedEmbed('https://www.twitch.tv/videos/123', 'docs.example.com')?.src)
      .toBe('https://player.twitch.tv/?video=123&parent=docs.example.com');
  });

  it.each(['https://evil.example/embed/dQw4w9WgXcQ', 'http://youtu.be/dQw4w9WgXcQ', 'javascript:alert(1)',
    'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ'])('refuses %s', (address) => {
    expect(allowedEmbed(address)).toBeUndefined();
  });

  it('drops any other frame and any handler when a document is cleaned', () => {
    const cleaned = cleanDocument('<iframe src="https://evil.example/"></iframe><audio src="http://a.example/a.mp3"></audio>' + video);
    expect(cleaned).toBe('<div data-youtube-video><iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"></iframe></div>');
  });
});

describe('new content through save and export', () => {
  const saved = cleanDocument(rich);

  it('survives cleaning on save', () => {
    for (const part of ['<details open', '<summary>More</summary>', 'data-latex="\\pi r^2"', 'data-type="block-math"',
      'data-type="mention"', '<audio src="https://media.example.com/a.mp3"', 'class="language-js"']) {
      expect(saved).toContain(part);
    }
  });

  it('keeps an inline equation when text beside it is replaced', () => {
    const { html } = patchDocument({ kind: 'Document', html: saved }, { op: 'doc.replace_text', find: 'Area', replace: 'Surface' });
    expect(html).toContain('data-latex="\\pi r^2"');
  });

  it('shows equations, videos and sounds to a reader of the document', () => {
    const { text } = readDocument({ kind: 'Document', html: saved });
    for (const part of ['\\pi r^2', 'a_1 + b', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://media.example.com/a.mp3']) {
      expect(text).toContain(part);
    }
  });

  it('writes Markdown with equation source, links and the code language', () => {
    const markdown = toMarkdown(saved);
    for (const part of ['**More**', 'Hidden', '$\\pi r^2$', '$$a_1 + b$$', '@Ada',
      '(https://www.youtube.com/watch?v=dQw4w9WgXcQ)', '(https://media.example.com/a.mp3)', '```js']) {
      expect(markdown).toContain(part);
    }
  });

  it('gives Word and PDF writers only content they can draw', () => {
    const { html } = fallbackHtml(saved, 'writer');
    expect(html).not.toMatch(/<(?:iframe|audio|details|summary)|data-latex/u);
    for (const part of ['More', 'Hidden', '<code>\\pi r^2</code>', 'href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"']) {
      expect(html).toContain(part);
    }
  });
});
