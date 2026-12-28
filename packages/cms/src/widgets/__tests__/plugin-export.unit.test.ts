import { describe, expect, it } from 'vitest';
import { parseFragment } from 'parse5';
import { embedMarkerSnippetFromConfig, scanEmbedMarkers } from '../markers/marker.js';
import { scanHtmlEmbeds, substituteHtmlEmbeds } from '../html/html-embeds.js';
import {
  fillPluginExportTemplate, resolvePluginExportEmbeds,
  type PluginExportRender, type PluginExportTemplate, type PluginExportsPort,
} from '../html/plugin-export.js';
import { validateServerWidgetFragment } from '../html/server-fragment.js';

const config = { type: 'plugin', plugin: 'example/login', component: 'button', version: 1, props: {} };
const snippet = (props: Record<string, unknown> = {}) => embedMarkerSnippetFromConfig({ config: { ...config, props } });
const definition: PluginExportTemplate = {
  plugin: 'example/login', component: 'button', version: 2, minVersion: 1, consent: 'necessary',
  template: '<a class="plugin-login-button" href="{{host.start}}"><span>{{props.label}}</span></a>',
  props: { label: 'Continue' }, host: { start: '/api/member/start' },
};
const rendered: PluginExportRender = {
  plugin: 'example/login', component: 'button', version: 1, consent: 'necessary',
  html: '<a class="plugin-login-button" href="/api/member/start"><span>Continue</span></a>',
};

function resolve(html: string, port?: PluginExportsPort) {
  return resolvePluginExportEmbeds({ refs: scanHtmlEmbeds({ html }), workspaceId: 'site-a', ...(port ? { port } : {}) });
}

describe('plugin marker serialization and substitution', () => {
  it('round trips apostrophes, ampersands, closing tags and future fields', () => {
    const complete = { ...config, props: { label: "Owner's & </div> {{host.secret}}" }, future: { enabled: true } };
    const html = embedMarkerSnippetFromConfig({ config: complete });
    expect(scanEmbedMarkers({ html }).markers[0]?.config).toEqual(complete);
    // Check the browser parser too: closing-tag text in an attribute cannot truncate the marker.
    const root = parseFragment(html);
    const node = root.childNodes[0];
    if (!node || !('attrs' in node)) throw new Error('missing marker element');
    expect(JSON.parse(node.attrs[0]!.value)).toEqual(complete);
  });

  it('keys every occurrence independently even with the same authored id', () => {
    const html = embedMarkerSnippetFromConfig({ config: { ...config, id: 'same' } });
    expect(scanHtmlEmbeds({ html: html + html }).map(ref => ref.id)).toEqual(['plugin:1', 'plugin:2']);
  });

  it.each([undefined, '', '<b>generic placeholder</b>'])('keeps wrapper and fallback for unresolved output %s', output => {
    const html = `<aside class="theme" style="color:red" aria-label="Sign in" data-embed-config='${JSON.stringify(config)}'><b>Try later</b></aside>`;
    expect(substituteHtmlEmbeds({ html, resolve: () => output })).toBe('<aside class="theme" style="color:red" aria-label="Sign in"><b>Try later</b></aside>');
  });

  it('keeps author hooks and overwrites all author-typed stamps with canonical values', () => {
    const html = `<section id="signin" class="theme" style="color:red" aria-label="Login" DATA-PLUGIN="wrong" data-component="wrong" data-embed-v="99" data-consent-category="marketing" data-embed-config='${JSON.stringify(config)}'><p>Sign-in help</p></section>`;
    expect(substituteHtmlEmbeds({ html, resolve: () => rendered })).toBe('<section id="signin" class="theme" style="color:red" aria-label="Login" data-plugin="example/login" data-component="button" data-embed-v="1"><p>Sign-in help</p>' + rendered.html + '</section>');
  });

  it('always keeps even a bare wrapper on success', () => {
    expect(substituteHtmlEmbeds({ html: snippet(), resolve: () => rendered })).toBe('<div data-plugin="example/login" data-component="button" data-embed-v="1">' + rendered.html + '</div>');
  });

  it('keeps existing widget, media, and content output byte-identical', () => {
    const html = `<div data-embed-config='{"type":"widget","id":"w"}'></div><figure class="photo" data-embed-config='{"type":"media","id":"m"}'></figure><main data-embed-config='{"type":"content","id":"c"}'></main>`;
    const outputs: Record<string, string> = { widget: '<b>Widget</b>', media: '<img src="/photo.png">', content: '<p>Body</p>' };
    expect(substituteHtmlEmbeds({ html, resolve: ref => outputs[ref.type] })).toBe('<b>Widget</b><figure class="photo"><img src="/photo.png"></figure><main><p>Body</p></main>');
  });
});

describe('plugin export template policy', () => {
  it.each(['/some/path', 'https://example.com/path', '//example.com/path', 'javascript:alert(1)'])('refuses literal URL %s in every supported URL attribute', value => {
    for (const template of [`<a href="${value}">Link</a>`, `<img src="${value}" alt="">`, `<form action="${value}"></form>`]) {
      expect(() => fillPluginExportTemplate({ definition: { ...definition, template } })).toThrow(value.startsWith('//') || value.startsWith('javascript:') ? 'unsafe widget URL' : 'plugin export URL must be a whole hostLinks or assets slot');
    }
  });

  it.each([
    '<a HREF="&#47;some/path">Link</a>', '<a href=/some/path>Link</a>', '<a href="">Link</a>',
    '<a href="/prefix{{host.start}}">Link</a>', '<a href="{{host.start}}/suffix">Link</a>',
    '<a href="{{host.start}}{{host.start}}">Link</a>', '<a href="{{host.links.start}}">Link</a>',
    '<img src="{{host.assets.mark}}?literal=1" alt="">',
  ])('requires one complete declared host URL slot: %s', template => {
    expect(() => fillPluginExportTemplate({ definition: { ...definition, template } }))
      .toThrow('plugin export URL must be a whole hostLinks or assets slot');
  });

  it.each([
    ['<a href="{{host.signIn}}">Link</a>', '<a href="/member/sign-in">Link</a>'],
    ['<img src="{{host.assets.mark}}" alt="">', '<img src="/plugin-assets/mark.png" alt="">'],
  ])('accepts the host-resolved URL slot in %s', (template, expected) => {
    expect(fillPluginExportTemplate({ definition: { ...definition, template,
      host: { signIn: '/member/sign-in', assets: { mark: '/plugin-assets/mark.png' } },
    } })).toBe(expected);
  });

  it.each([
    '<img srcset="/image.png 1x" alt="">', '<button formaction="/submit">Submit</button>',
    '<div poster="/poster.png"></div>', '<a xlink:href="/link">Link</a>',
    '<span style="background:url(/image.png)">Image</span>',
  ])('retains the fragment policy refusal for unsupported URL sinks: %s', template => {
    expect(() => fillPluginExportTemplate({ definition: { ...definition, template } })).toThrow('executable or unsupported widget attribute');
  });

  it('escapes text and attributes without interpreting values as template source', () => {
    const label = `Owner's " & </span><script>x</script> {{host.secret}}`;
    const html = fillPluginExportTemplate({ definition: { ...definition, template: '<span title="{{props.label}}">{{props.label}}</span>', props: { label } } });
    const node = parseFragment(html).childNodes[0];
    if (!node || !('attrs' in node)) throw new Error('missing span');
    expect(node.attrs[0]?.value).toBe(label);
    expect(node.childNodes).toEqual([expect.objectContaining({ nodeName: '#text', value: label })]);
    // Attribute text needs no tag escaping; the text-node copy must serialize as inert entities.
    expect(html).toContain('&lt;/span&gt;&lt;script&gt;');
  });

  it.each(['javascript:alert(1)', '//evil.example/start', 'https://evil.example/start', '/\\evil.example', '/path\nnext'])('refuses host URL %s', start => {
    expect(() => fillPluginExportTemplate({ definition: { ...definition, host: { start } } })).toThrow('plugin export URL must be a local path');
  });

  it.each([
    ['<script>x</script>', 'executable or unsupported widget element'],
    ['<span style="color:red">x</span>', 'executable or unsupported widget attribute'],
    ['<span onclick="x">x</span>', 'executable or unsupported widget attribute'],
    ['<span data-embed-config="x">x</span>', 'executable or unsupported widget attribute'],
    ['<span data-page-region="x">x</span>', 'executable or unsupported widget attribute'],
    ['<a href="{{props.url}}">x</a>', 'plugin export URL must be a whole hostLinks or assets slot'],
    ['<span title={{props.label}}>x</span>', 'plugin export slots require quoted attributes'],
    ['<span>{{props.missing}}</span>', 'unknown plugin export slot'],
    ['<span>{{props.__proto__.x}}</span>', 'unknown plugin export slot'],
    ['<span>{{include template}}</span>', 'unsupported plugin export slot'],
    ['<!-- {{props.label}} -->', 'plugin export slots cannot appear in comments'],
  ] as const)('refuses unsupported template %s', (template, message) => {
    expect(() => fillPluginExportTemplate({ definition: { ...definition, template, props: { label: 'hi', url: '/safe' } } })).toThrow(message);
  });

  it('uses the existing fragment byte cap', () => {
    expect(() => fillPluginExportTemplate({ definition: { ...definition, template: '<span>{{props.label}}</span>', props: { label: 'x'.repeat(65536) } } })).toThrow('size cap');
  });
});

describe('plugin export occurrence resolution', () => {
  it.each(['/some/path', 'https://example.com/path', '//example.com/path', 'javascript:alert(1)'])('keeps authored fallback for literal URL %s and still renders the next occurrence', async value => {
    const html = snippet().replace('></div>', '><b>Author fallback</b></div>') + snippet();
    let calls = 0;
    const result = await resolve(html, { resolve: async () => calls++ === 0
      ? { ...definition, template: `<a href="${value}">Refused link</a>` } : definition });
    expect([...result.keys()]).toEqual(['plugin:2']);
    expect(substituteHtmlEmbeds({ html, resolve: ref => result.get(ref.id!)?.props as unknown as PluginExportRender | undefined }))
      .toBe('<div><b>Author fallback</b></div><div data-plugin="example/login" data-component="button" data-embed-v="1">' + rendered.html + '</div>');
  });

  it('does not require a port and never emits a placeholder IR', async () => {
    expect([...await resolve(snippet())]).toEqual([]);
  });

  it('renders different props per occurrence and carries canonical metadata into substitution', async () => {
    const html = snippet({ label: 'One' }) + snippet({ label: 'Two' });
    const result = await resolve(html, { resolve: async ({ config: marker, workspaceId }) => {
      expect(workspaceId).toBe('site-a');
      return { ...definition, props: marker.props as Record<string, unknown> };
    } });
    expect(result.get('plugin:1')?.props.html).toContain('<span>One</span>');
    expect(result.get('plugin:2')?.props.html).toContain('<span>Two</span>');
    const output = substituteHtmlEmbeds({ html, resolve: ref => result.get(ref.id!)?.props as unknown as PluginExportRender | undefined });
    expect(output).toContain('<span>One</span>');
    expect(output).toContain('<span>Two</span>');
    expect(output).not.toContain('data-embed-config');
  });

  it.each([undefined, 1, 2, 0, 3, -1, 1.5, '1', null])('applies the declared version range to %s', async version => {
    const marker = { ...config, version };
    const result = await resolve(embedMarkerSnippetFromConfig({ config: marker }), { resolve: async () => definition });
    const accepted = version === undefined || version === 1 || version === 2;
    expect(result.size).toBe(accepted ? 1 : 0);
    if (accepted) expect(result.get('plugin:1')?.props.version).toBe(version ?? 1);
  });

  it('refuses retired marker contracts', async () => {
    const result = await resolve(snippet(), { resolve: async () => ({ ...definition, minVersion: 2 }) });
    expect(result.size).toBe(0);
  });

  it.each(['unavailable', 'schema failure', 'unsafe fragment'])('falls back on %s while preserving the next occurrence', async reason => {
    let calls = 0;
    const result = await resolve(snippet() + snippet(), { resolve: async () => {
      if (calls++ > 0) return definition;
      if (reason === 'unavailable') return undefined;
      if (reason === 'schema failure') throw new Error('invalid props');
      return { ...definition, template: '<iframe></iframe>' };
    } });
    expect([...result.keys()]).toEqual(['plugin:2']);
  });
});


it('non-executable plugin fragments do not carry unused consent stamps', () => {
  expect(substituteHtmlEmbeds({ html: snippet(), resolve: () => rendered })).not.toContain('data-consent-category');
});

describe('plugin exports with declared external hosts', () => {
  const frame: PluginExportTemplate = {
    plugin: 'example/booking', component: 'calendar', version: 1, consent: 'necessary',
    template: '<div class="c"><iframe class="c__frame" src="{{props.url}}" title="Book" loading="lazy"></iframe><a href="{{props.url}}">Open</a></div>',
    props: { url: 'https://book.vendor.test/me/30min' }, frameHosts: ['https://book.vendor.test'],
  };
  const iframeAttrs = (html: string) => {
    const found: Record<string, string>[] = [];
    const walk = (node: { childNodes?: unknown[]; tagName?: string; attrs?: { name: string; value: string }[] }) => {
      if (node.tagName === 'iframe') found.push(Object.fromEntries(node.attrs!.map(attr => [attr.name, attr.value])));
      (node.childNodes as typeof node[] | undefined)?.forEach(walk);
    };
    walk(parseFragment(html) as never);
    return found;
  };

  it('fills a frame and link from a prop on a declared host', () => {
    const html = fillPluginExportTemplate({ definition: frame });
    expect(iframeAttrs(html)[0]).toMatchObject({ src: 'https://book.vendor.test/me/30min', title: 'Book', loading: 'lazy' });
    expect(html).toContain('<a href="https://book.vendor.test/me/30min">Open</a>');
  });

  it('holds the frame until the visitor allows its consent category', () => {
    const html = fillPluginExportTemplate({ definition: { ...frame, consent: 'functional' } });
    const attrs = iframeAttrs(html)[0]!;
    expect(attrs).not.toHaveProperty('src');
    expect(attrs['data-src']).toBe('https://book.vendor.test/me/30min');
    expect(JSON.parse(attrs['data-jini-consent']!)).toEqual(['functional']);
    expect(html).toContain('<a href="https://book.vendor.test/me/30min">Open</a>');
  });

  it('loads the frame directly when the site turned consent off', () => {
    const html = fillPluginExportTemplate({ definition: { ...frame, consent: 'functional', consentOff: true } });
    expect(iframeAttrs(html)[0]).toMatchObject({ src: 'https://book.vendor.test/me/30min' });
    expect(iframeAttrs(html)[0]).not.toHaveProperty('data-jini-consent');
  });

  it.each([
    ['another host', 'https://evil.test/me'],
    ['a lookalike host', 'https://book.vendor.test.evil.test/me'],
    ['plain HTTP', 'http://book.vendor.test/me'],
    ['embedded credentials', 'https://user:pw@book.vendor.test/me'],
    ['a script URL', 'javascript:alert(1)'],
  ])('refuses a prop URL on %s', (_name, url) => {
    expect(() => fillPluginExportTemplate({ definition: { ...frame, props: { url } } })).toThrow('plugin export URL must be on a declared host');
  });

  it('refuses a frame when the export declares no frame host', () => {
    const { frameHosts: _dropped, ...undeclared } = frame;
    expect(() => fillPluginExportTemplate({ definition: undeclared })).toThrow('executable or unsupported widget element');
  });

  it('refuses a frame pointing anywhere but a whole prop slot on a declared host', () => {
    expect(() => fillPluginExportTemplate({ definition: { ...frame, template: '<iframe src="https://evil.test/x"></iframe>' } })).toThrow('plugin export URL must be a whole hostLinks or assets slot');
    expect(() => fillPluginExportTemplate({ definition: { ...frame, template: '<iframe srcdoc="<b>x</b>" src="{{props.url}}"></iframe>' } })).toThrow('unsupported widget frame');
  });

  it('keeps ordinary server widgets free of frames', () => {
    expect(() => validateServerWidgetFragment({ html: '<iframe src="https://book.vendor.test/me"></iframe>' })).toThrow('executable or unsupported widget element');
  });

  it('gives declared scripts their data attributes, but never the reserved ones', () => {
    const scripted: PluginExportTemplate = { ...definition, template: '<div data-chat-id="{{props.label}}"></div>', scriptData: true };
    expect(fillPluginExportTemplate({ definition: scripted })).toBe('<div data-chat-id="Continue"></div>');
    expect(() => fillPluginExportTemplate({ definition: { ...scripted, scriptData: false } })).toThrow('executable or unsupported widget attribute');
    for (const name of ['data-embed-config', 'data-agent-element', 'data-src', 'data-jini-consent', 'data-consent-category', 'data-consent-action']) {
      expect(() => fillPluginExportTemplate({ definition: { ...scripted, template: `<div ${name}="x"></div>` } })).toThrow('executable or unsupported widget attribute');
    }
  });
});

// Stryker run-2 (cms plugin-export.ts 85.2 %): each guard is pinned by the error it alone raises, so
// a layered refusal elsewhere (fragment policy, try/catch) cannot hide its removal.
describe('plugin export guards, each pinned by its own error', () => {
  const fill = (patch: Partial<PluginExportTemplate>) => fillPluginExportTemplate({ definition: { ...definition, ...patch } });

  it.each(['//evil.example/start', '//', '///evil.example'])('refuses protocol-relative host URL %s as a non-local path (open-redirect guard)', start => {
    expect(() => fill({ host: { start } })).toThrow('plugin export URL must be a local path');
  });

  it.each(['/a b', '/a\u0000b', '/a\tb', '/a\\b', 'relative/path', ''])('refuses non-local host URL %j by the local-path rule', start => {
    expect(() => fill({ host: { start } })).toThrow('plugin export URL must be a local path');
  });

  it('accepts a local host URL that merely ends in a slash or contains "//" later', () => {
    expect(fill({ host: { start: '/member//start/' } })).toContain('href="/member//start/"');
  });

  it.each([
    ['inherited prototype key', '{{props.constructor}}', { label: 'hi' }],
    ['__proto__ path', '{{props.__proto__}}', { label: 'hi' }],
    ['own property of a string (length)', '{{props.label.length}}', { label: 'hi' }],
    ['own property of a number', '{{props.n.toFixed}}', { n: 3 }],
    ['path through null', '{{props.n.x}}', { n: null }],
    ['missing key', '{{props.missing}}', { label: 'hi' }],
  ])('refuses a slot that is not an own object key: %s', (_name, slot, props) => {
    expect(() => fill({ template: `<span>${slot}</span>`, props })).toThrow('unknown plugin export slot');
  });

  it('refuses a slot through a host scope that is absent', () => {
    const { host: _host, ...withoutHost } = definition;
    expect(() => fillPluginExportTemplate({ definition: { ...withoutHost, template: '<span>{{host.start}}</span>' } })).toThrow('unknown plugin export slot');
  });

  it.each([
    ['object', { a: 1 }], ['array', ['a']], ['null', null], ['own undefined', undefined],
  ])('refuses a non-scalar %s slot value', (_name, value) => {
    expect(() => fill({ template: '<span>{{props.v}}</span>', props: { v: value } })).toThrow('non-scalar plugin export slot');
  });

  it.each([['string', 'x', 'x'], ['number', 2.5, '2.5'], ['boolean', false, 'false']])('fills a %s scalar slot', (_name, value, text) => {
    expect(fill({ template: '<span>{{props.v}}</span>', props: { v: value } })).toBe(`<span>${text}</span>`);
  });

  it('reads nested own keys and tolerates whitespace inside the braces', () => {
    expect(fill({ template: '<span>{{ props.a.b }}|{{props.a.b}}|{{\tprops.a.b\n}}</span>', props: { a: { b: 'deep' } } })).toBe('<span>deep|deep|deep</span>');
  });

  it('a non-whitespace character inside the braces is not a slot', () => {
    expect(() => fill({ template: '<span>{{xprops.label}}</span>' })).toThrow('unsupported plugin export slot');
    expect(() => fill({ template: '<span>{{props.label}x}</span>' })).toThrow('unsupported plugin export slot');
  });

  it.each([
    '<span class="a" title={{props.label}}>x</span>',
    '<span title=x"{{props.label}}>x</span>',
    "<span title={{props.label}}='x'>x</span>",
  ])('refuses an unquoted slot attribute even next to quotes: %s', template => {
    expect(() => fill({ template })).toThrow('plugin export slots require quoted attributes');
  });

  it("accepts single-quoted and spaced quoted slot attributes", () => {
    expect(fill({ template: "<span title='{{props.label}}'>x</span>" })).toBe('<span title="Continue">x</span>');
    expect(fill({ template: '<span title = "{{props.label}}">x</span>' })).toBe('<span title="Continue">x</span>');
  });

  it('refuses a slot inside a comment with the comment error, but keeps an inert comment', () => {
    expect(() => fill({ template: '<span>x</span><!-- {{props.label}} -->' })).toThrow('plugin export slots cannot appear in comments');
    expect(() => fill({ template: '<!-- }} -->' })).toThrow('plugin export slots cannot appear in comments');
    expect(fill({ template: '<!-- note --><span>{{props.label}}</span>' })).toContain('<span>Continue</span>');
  });

  it('fills top-level text nodes, not only element children', () => {
    expect(fill({ template: '{{props.label}} <b>!</b>' })).toBe('Continue <b>!</b>');
  });
});

describe('plugin export admission, each refusal alone', () => {
  const resolveWith = (patch: Partial<PluginExportTemplate>, marker: Record<string, unknown> = {}) =>
    resolve(embedMarkerSnippetFromConfig({ config: { ...config, ...marker } }), { resolve: async () => ({ ...definition, ...patch }) });

  it('refuses version 0 even when the definition admits minVersion 0', async () => {
    expect((await resolveWith({ minVersion: 0 }, { version: 0 })).size).toBe(0);
    expect((await resolveWith({ minVersion: 0 }, { version: 1 })).size).toBe(1);
  });

  it('refuses a version above the definition and below its minimum', async () => {
    expect((await resolveWith({ version: 2 }, { version: 3 })).size).toBe(0);
    expect((await resolveWith({ minVersion: 2, version: 3 }, { version: 1 })).size).toBe(0);
    expect((await resolveWith({ minVersion: 2, version: 3 }, { version: 3 })).size).toBe(1);
  });

  it.each([['tracking', 0], ['', 0], ['necessary', 1], ['marketing', 1]])('consent %j admits %i exports', async (consent, size) => {
    expect((await resolveWith({ consent: consent as PluginExportTemplate['consent'] })).size).toBe(size);
  });

  it('never calls the port for a ref missing its id or its config', async () => {
    const calls: unknown[] = [];
    const port: PluginExportsPort = { resolve: async (input) => { calls.push(input); return definition; } };
    const ref = scanHtmlEmbeds({ html: snippet() })[0]!;
    const { config: _config, ...withoutConfig } = ref;
    const result = await resolvePluginExportEmbeds({ refs: [{ ...ref, id: null }, { ...ref, id: '' }, withoutConfig, ref], port, workspaceId: 'site-a' });
    expect(calls).toHaveLength(1);
    expect([...result.keys()]).toEqual([ref.id]);
  });
});
