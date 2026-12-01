import { expect, it } from "vitest";
import { hero, section, announcement, ctaBand, featureGrid } from "../components/marketing.js";

it("refuses disallowed action hrefs while using supplied media classes", () => {
  const mediaPlaceholderClasses = { box: "host-box", label: "host-label" };
  const props = { title: "<Title>", media: { label: "<Image>" }, actions: [{ href: "javascript:alert(1)", label: "<Go>" }] };
  const html = hero({ props, mediaPlaceholderClasses });
  expect(html).not.toContain("javascript:"); expect(html).toContain('href="#"');
  expect(html).toContain('class="host-box"'); expect(html).toContain('class="host-label"');
  expect(html).toContain("&lt;Title&gt;"); expect(html).toContain("&lt;Go&gt;");
  expect(section({ props, mediaPlaceholderClasses })).toContain('class="host-box"');
  expect(ctaBand({ props })).not.toContain("javascript:");
  expect(announcement({ props: { text: "Hello", link: { href: "javascript:alert(1)", label: "Go" } } })).not.toContain("javascript:");
  expect(featureGrid({ props: { items: [{ title: "<Card>", body: "<Body>" }] } })).toContain("&lt;Card&gt;");
});

it("renders a left-media section with escaped lists and distinct action styles", () => {
  const html = section({
    props: {
      id: 'stories"today', side: "left", title: "Today <now>", eyebrow: "Local & live", lead: "Lead & intro",
      body: ["Line & detail"], bullets: ["One <two>"], media: { label: "Map" },
      actions: [{ href: "/today" }, { href: "/archive", label: "Past & present" }, null],
    },
    mediaPlaceholderClasses: { box: "frame", label: "caption" },
  });
  expect(html).toBe(
    '<section class="section section--media-left" id="stories&quot;today"><div class="wrap section__inner"><div class="section__text"><p class="eyebrow">Local &amp; live</p><h2 class="section__title">Today &lt;now&gt;</h2><p class="section__lead">Lead &amp; intro</p><p>Line &amp; detail</p><ul class="ticks"><li>One &lt;two&gt;</li></ul><div class="actions"><a class="btn btn--primary" href="/today">Learn more</a><a class="btn btn--ghost" href="/archive">Past &amp; present</a></div></div><div class="section__media"><figure class="frame" style="aspect-ratio:16 / 9"><span class="caption">Map</span></figure></div></div></section>',
  );
});

it("omits an empty announcement and gives a present link its default label", () => {
  expect(announcement({ props: { link: { href: "/offers" } } })).toBe("");
  expect(announcement({ props: { text: "News & notes", link: { href: "/offers" } } })).toBe(
    '<div class="topbar"><div class="wrap"><p class="topbar__text">News &amp; notes <a class="topbar__link" href="/offers">Learn more →</a></p></div></div>',
  );
});

it("renders a text-only hero without empty optional wrappers", () => {
  expect(hero({ props: { title: "Start <here>", actions: [null, false] },
    mediaPlaceholderClasses: { box: "frame", label: "caption" } })).toBe(
    '<section class="hero"><div class="wrap hero__inner"><div class="hero__text"><h1 class="hero__title">Start &lt;here&gt;</h1></div></div></section>',
  );
});

it("escapes hero decorations and CTA copy and omits an absent announcement link", () => {
  const html = hero({ props: { title: "Welcome", badge: "New <now>", eyebrow: "A & B", subtitle: "Read <on>" },
    mediaPlaceholderClasses: { box: "frame", label: "caption" } });
  expect(html).toBe('<section class="hero"><div class="wrap hero__inner"><div class="hero__text"><span class="hero__badge">New &lt;now&gt;</span><p class="eyebrow">A &amp; B</p><h1 class="hero__title">Welcome</h1><p class="hero__sub">Read &lt;on&gt;</p></div></div></section>');
  expect(ctaBand({ props: { title: "Join <us>", eyebrow: "A & B", subtitle: "Start <today>" } })).toBe(
    '<section class="cta"><div class="wrap"><div class="cta__inner"><p class="eyebrow eyebrow--on-dark">A &amp; B</p><h2 class="cta__title">Join &lt;us&gt;</h2><p class="cta__sub">Start &lt;today&gt;</p></div></div></section>',
  );
  expect(announcement({ props: { text: "News & notes" } })).toBe(
    '<div class="topbar"><div class="wrap"><p class="topbar__text">News &amp; notes</p></div></div>',
  );
});

it("uses a plain section without media and the default right side when media is present", () => {
  const mediaPlaceholderClasses = { box: "frame", label: "caption" };
  expect(section({ props: {}, mediaPlaceholderClasses })).toBe(
    '<section class="section section--plain"><div class="wrap section__inner"><div class="section__text"></div></div></section>',
  );
  expect(section({ props: { media: { label: "Map" } }, mediaPlaceholderClasses })).toBe(
    '<section class="section section--media-right"><div class="wrap section__inner"><div class="section__text"></div><div class="section__media"><figure class="frame" style="aspect-ratio:16 / 9"><span class="caption">Map</span></figure></div></div></section>',
  );
});

it("keeps valid feature cards around malformed items and escapes optional headings and tags", () => {
  expect(featureGrid({ props: { eyebrow: "A & B", title: "Our <features>", items: [
    null, { title: "One", body: "First", tag: "New <now>" }, false, { title: "Two", body: "Second" }, "bad",
  ] } })).toBe('<section class="feature-grid"><div class="wrap"><header class="feature-grid__head"><p class="eyebrow">A &amp; B</p><h2 class="section__title">Our &lt;features&gt;</h2></header><div class="features"><article class="feature"><div class="feature__head"><span class="feature__tag">New &lt;now&gt;</span><h3 class="feature__title">One</h3></div><p class="feature__body">First</p></article><article class="feature"><div class="feature__head"><h3 class="feature__title">Two</h3></div><p class="feature__body">Second</p></article></div></div></section>');
});
