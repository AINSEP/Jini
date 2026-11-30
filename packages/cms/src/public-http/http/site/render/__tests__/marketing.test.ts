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


it("renders optional hero and CTA copy and omits absent media and actions", () => {
  const mediaPlaceholderClasses = { box: "frame", label: "caption" };
  expect(hero({ props: { title: "Welcome", badge: "New <now>", eyebrow: "Local & live", subtitle: "Read <on>" }, mediaPlaceholderClasses })).toBe('<section class="hero"><div class="wrap hero__inner"><div class="hero__text"><span class="hero__badge">New &lt;now&gt;</span><p class="eyebrow">Local &amp; live</p><h1 class="hero__title">Welcome</h1><p class="hero__sub">Read &lt;on&gt;</p></div></div></section>');
  expect(ctaBand({ props: { title: "Join", eyebrow: "Now & then", subtitle: "Read <more>" } })).toBe('<section class="cta"><div class="wrap"><div class="cta__inner"><p class="eyebrow eyebrow--on-dark">Now &amp; then</p><h2 class="cta__title">Join</h2><p class="cta__sub">Read &lt;more&gt;</p></div></div></section>');
  expect(announcement({ props: { text: "News <today>" } })).toBe('<div class="topbar"><div class="wrap"><p class="topbar__text">News &lt;today&gt;</p></div></div>');
});

it("renders plain and default-right sections without empty copy wrappers", () => {
  const mediaPlaceholderClasses = { box: "frame", label: "caption" };
  expect(section({ props: {}, mediaPlaceholderClasses })).toBe('<section class="section section--plain"><div class="wrap section__inner"><div class="section__text"></div></div></section>');
  const right = section({ props: { media: { label: "Map" } }, mediaPlaceholderClasses });
  expect(right).toContain('<section class="section section--media-right">');
  expect(right).toContain('<span class="caption">Map</span>');
  expect(featureGrid({ props: { eyebrow: "Our & yours", title: "Features <today>", items: [null, { tag: "New <tag>", title: "Maps", body: "Go & see" }] } })).toBe('<section class="feature-grid"><div class="wrap"><header class="feature-grid__head"><p class="eyebrow">Our &amp; yours</p><h2 class="section__title">Features &lt;today&gt;</h2></header><div class="features"><article class="feature"><div class="feature__head"><span class="feature__tag">New &lt;tag&gt;</span><h3 class="feature__title">Maps</h3></div><p class="feature__body">Go &amp; see</p></article></div></div></section>');
});
