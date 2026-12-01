import { expect, it } from 'vitest';
import { landingPages, staticLandingPage } from '../static-download-landing.js';

it('escapes site and page labels without changing delivered hrefs', () => {
  const href = 'sites/theme/a%20b/index.html';
  const html = staticLandingPage({ siteName: '<Site & Name>', themes: [{ title: '<Theme>', folder: 'theme', active: true,
    pages: [{ href, title: '<Page>', label: '/<label>/' }] }] }).toString();
  expect(html).toContain('<title>&lt;Site &amp; Name&gt; — static copy</title>');
  expect(html).toContain('<h1>&lt;Site &amp; Name&gt;</h1>');
  expect(html).toContain('<h2>&lt;Theme&gt;</h2>');
  expect(html).toContain(`<a href="${href}"><span>&lt;Page&gt;</span><small>/&lt;label&gt;/</small></a>`);
  expect(html).toContain('1 theme'); expect(html).toContain('1 page');
  const empty = staticLandingPage({ siteName: 'Empty', themes: [] }).toString();
  expect(empty).toContain('0 themes'); expect(empty).toContain('<section class="themes"></section>');
});

it('lists delivered pages home-first, strips their common theme suffix and preserves encoded links', () => {
  const page = (path: string, title: string) => ({ path, content: Buffer.from(`<!-- <title>Ignored</title> --><title>${title}</title>`) });
  const files = [
    page('sites/studio/z #/index.html', 'Latest | Studio'),
    page('sites/studio/index.html', 'Home | Studio'),
    page('sites/studio/a/index.html', 'About | Studio'),
    page('sites/studio/404.html', 'Missing | Studio'),
    page('sites/studio/redirect.html', 'Redirect'),
    page('sites/other/index.html', 'Another'),
  ];
  const required = { files, folder: 'studio', skip: new Set(['sites/studio/redirect.html']), extractPlainText: ({ html }: { html: string }) => html };
  expect(landingPages(required)).toEqual([
    { href: 'sites/studio/index.html', label: '/', title: 'Home' },
    { href: 'sites/studio/a/index.html', label: '/a/', title: 'About' },
    { href: 'sites/studio/z%20%23/index.html', label: '/z #/', title: 'Latest' },
  ]);
  expect(landingPages({ ...required, files: files.slice(0, 1) })).toEqual([
    { href: 'sites/studio/z%20%23/index.html', label: '/z #/', title: 'Latest | Studio' },
  ]);
});

it('uses path labels for absent titles, bounds long titles and keeps differing suffixes', () => {
  const result = landingPages({ folder: 't', skip: new Set(), extractPlainText: ({ html }) => html,
    files: [
      { path: 'sites/t/c.html', content: Buffer.from(`<title>${'x'.repeat(121)}</title>`) },
      { path: 'sites/t/a.html', content: Buffer.from('<p>No title</p>') },
      { path: 'sites/t/b.html', content: Buffer.from('<title>  </title>') },
      { path: 'sites/t/d.html', content: Buffer.from('<title>About | One</title>') },
      { path: 'sites/t/e.html', content: Buffer.from('<title>Blog | Other</title>') },
    ],
  });
  expect(result).toEqual([
    { href: 'sites/t/a.html', label: '/a.html', title: '/a.html' },
    { href: 'sites/t/b.html', label: '/b.html', title: '/b.html' },
    { href: 'sites/t/c.html', label: '/c.html', title: 'x'.repeat(119) + '…' },
    { href: 'sites/t/d.html', label: '/d.html', title: 'About | One' },
    { href: 'sites/t/e.html', label: '/e.html', title: 'Blog | Other' },
  ]);
});

it('renders empty and inactive theme cards and labels the home button explicitly', () => {
  const html = staticLandingPage({ siteName: 'Site', exportedWords: '<today>', themes: [
    { title: 'Empty', folder: 'empty', active: false, pages: [] },
    { title: 'Active', folder: 'active', active: true, pages: [{ href: 'sites/active/index.html', label: '/', title: 'Welcome' }] },
  ] }).toString();
  expect(html).toContain('<p class="meta">Exported &lt;today&gt; · 2 themes</p>');
  expect(html).toContain('<article class="card"><div class="card-head"><h2>Empty</h2></div><p class="count">0 pages · sites/empty/</p><ul></ul></article>');
  expect(html).toContain('<a class="open" href="sites/active/index.html">Open home page</a>');
});

it('returns no landing links when every delivered file is outside the eligible page set', () => {
  expect(landingPages({ folder: 'studio', skip: new Set(['sites/studio/redirect.html']),
    extractPlainText: ({ html }) => html, files: [
      { path: 'sites/other/index.html', content: Buffer.from('<title>Other home</title>') },
      { path: 'sites/studio/404.html', content: Buffer.from('<title>Not found</title>') },
      { path: 'sites/studio/redirect.html', content: Buffer.from('<title>Moved</title>') },
      { path: 'sites/studio/style.css', content: Buffer.from('body {}') },
    ],
  })).toEqual([]);
});

it('retains every complete title when only some pages share the first page suffix', () => {
  expect(landingPages({ folder: 'studio', skip: new Set(), extractPlainText: ({ html }) => html,
    files: [
      { path: 'sites/studio/index.html', content: Buffer.from('<title>Home | Studio</title>') },
      { path: 'sites/studio/about.html', content: Buffer.from('<title>About | Studio</title>') },
      { path: 'sites/studio/blog.html', content: Buffer.from('<title>Blog | Journal</title>') },
    ],
  })).toEqual([
    { href: 'sites/studio/index.html', label: '/', title: 'Home | Studio' },
    { href: 'sites/studio/about.html', label: '/about.html', title: 'About | Studio' },
    { href: 'sites/studio/blog.html', label: '/blog.html', title: 'Blog | Journal' },
  ]);
});
