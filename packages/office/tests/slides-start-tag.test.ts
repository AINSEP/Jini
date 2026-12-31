import { describe, expect, it } from 'vitest';
import { placeInStyle } from '../src/slides/react/box-geometry.js';

const set = { left: '1px' };

describe('placeInStyle reads a start tag as the author wrote it', () => {
  it.each([
    ['double-quoted', '<div style="color: red" id="a">', '<div style="color: red; left: 1px" id="a">'],
    ['single-quoted', "<div style='color: red' id='a'>", "<div style=\"color: red; left: 1px\" id='a'>"],
    ['unquoted', '<div style=color:red id=a>', '<div style="color:red; left: 1px" id=a>'],
    ['valueless', '<div style hidden>', '<div style="left: 1px" hidden>'],
    ['other valueless attributes', '<video muted controls>', '<video muted controls style="left: 1px">'],
    ['self-closing', '<img src="a.png"/>', '<img src="a.png" style="left: 1px"/>'],
    ['self-closing after a space', '<br />', '<br style="left: 1px" />'],
    ['a bare value ending in a slash', '<a href=/x/ >', '<a href=/x/ style="left: 1px" >'],
    ['odd whitespace', '<div\n\tSTYLE\n =\t"color: red"\u00a0id=a\n>', '<div\n\tstyle="color: red; left: 1px"\u00a0id=a\n>'],
    ['a quote that never closes', '<div title="x style=color:red>', '<div title="x style="color:red; left: 1px">'],
    ['style inside a quoted value', '<div title=" style=x">', '<div title=" style=x" style="left: 1px">'],
    ['an equals sign with no value', '<div style= >', '<div style="left: 1px"= >'],
  ])('%s', (_name, tag, written) => {
    expect(placeInStyle(tag, set)).toBe(written);
  });

  it.each([
    ['a long run of spaces', `<div${' '.repeat(100_000)}=>`],
    ['a long run of spaces before no close', `<div a${' '.repeat(100_000)}b>`],
    ['many unclosed quotes', `<div${' a="'.repeat(20_000)}>`],
    ['a long run of unclosed single quotes', `<div a='${' b='.repeat(20_000)}>`],
  ])('finishes quickly on %s', (_name, tag) => {
    const before = performance.now();
    expect(placeInStyle(tag, set)).toContain('left: 1px');
    expect(performance.now() - before).toBeLessThan(1000);
  });
});
