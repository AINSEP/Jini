/**
 * The theme token contract: every token a theme.css can set, in one list.
 * The package validator (src/shared/theme-package.ts), the "What a theme needs" dialog
 * and the downloadable template all read this list, so they can never disagree.
 * Required tokens are the identity of a theme. Every other token falls back to the
 * default theme, then to Jini's own default theme.
 */
export type ThemeTokenGroup = 'Type' | 'Colour' | 'Accent' | 'Sidebar' | 'Status' | 'Shape' | 'Space' | 'Frame';
export type ThemeToken = { name: string; group: ThemeTokenGroup; required: boolean; description: string };

const token = (group: ThemeTokenGroup, required: boolean) => (name: string, description: string): ThemeToken =>
  ({ name, group, required, description });
const type = token('Type', false);
const colour = token('Colour', false);
const must = (group: ThemeTokenGroup) => token(group, true);

export const themeTokens: readonly ThemeToken[] = [
  must('Type')('--font-ui', 'Font for everyday text: menus, buttons, forms.'),
  type('--font-display', 'Font for page titles and large headings.'),
  type('--font-mono', 'Font for code and colour values.'),
  type('--weight-display', 'Weight of page titles, from thin (300) to bold (700).'),
  type('--weight-heading', 'Weight of section headings, card titles and sidebar group names.'),
  type('--weight-strong', 'Weight of emphasised labels and buttons.'),
  type('--weight-body', 'Weight of sidebar items and body labels.'),
  type('--tracking-display', 'Letter spacing of page titles, such as -0.04em.'),
  ...(['2xs', 'xs', 'sm', 'base', 'md', 'lg', 'xl', 'display'] as const)
    .map(size => type('--text-' + size, size === 'display' ? 'Size of page titles.' : 'Text size step ' + size + '.')),

  must('Colour')('--bg', 'Page canvas behind everything.'),
  must('Colour')('--surface', 'Cards, panels and dialogs.'),
  colour('--surface-2', 'Inset areas inside a card, such as fields and option tiles.'),
  colour('--surface-3', 'Hover and pressed areas inside a card.'),
  must('Colour')('--fg', 'Main text.'),
  colour('--fg-2', 'Secondary text that still needs to be read easily.'),
  must('Colour')('--muted', 'Hints, descriptions and placeholder text.'),
  colour('--faint', 'Very quiet text and dividers.'),
  must('Colour')('--border', 'Card and field outlines.'),
  colour('--border-strong', 'Outlines that need to stand out, such as on hover.'),
  must('Colour')('--primary', 'Main buttons.'),
  must('Colour')('--primary-ink', 'Text on main buttons.'),
  colour('--primary-dim', 'A soft tint of the primary colour.'),
  colour('--focus-ring', 'Keyboard focus outline.'),
  colour('--selected-ring', 'Outline of the selected option.'),
  colour('--selected-text', 'Text of the selected option.'),
  colour('--selected-text-on-tint', 'Selected text on a tinted background.'),
  colour('--overlay', 'Dimmed layer behind dialogs.'),
  colour('--chat-user-bubble', 'Background of your own chat messages.'),
  colour('--chat-user-bubble-ink', 'Text of your own chat messages.'),
  colour('--shadow-sm', 'Small shadow under cards.'),
  colour('--shadow-md', 'Larger shadow under menus and dialogs.'),
  colour('--composer-fill', 'Background of the chat composer on a framed theme.'),
  colour('--placeholder', 'Placeholder text in the chat composer.'),

  must('Accent')('--highlight', 'The one brand colour. The owner can replace it under Accent colour.'),
  must('Accent')('--highlight-ink', 'Text on the brand colour. Black or white, whichever reads better.'),
  token('Accent', false)('--accent-text', 'Text that uses the brand colour.'),
  token('Accent', false)('--accent-dim', 'A soft tint of the brand colour.'),

  token('Sidebar', false)('--nav-bg', 'Sidebar and top bar background. A see-through value is laid over the panel colour.'),
  token('Sidebar', false)('--nav-border', 'Line between the sidebar, the top bar and the page.'),
  token('Sidebar', false)('--nav-active-bg', 'Background of the current page in the sidebar.'),
  token('Sidebar', false)('--nav-active-fg', 'Text of the current page in the sidebar.'),
  token('Sidebar', false)('--nav-active-marker', 'Marker beside the current page in the sidebar.'),

  // The frame around the page. @jini-ai/theming/shell.css reads these; a theme that sets none is framed as before.
  ...([
    ['--shell-tint', 'Colour of the large panels: sidebar, page and chat.'],
    ['--shell-opacity', 'How solid those panels are, from 0% to 100%.'],
    ['--shell-blur', 'Blur behind those panels, from 0px to 40px.'],
    ['--shell-saturate', 'Colour strength behind those panels, from 0.5 to 2.'],
    ['--shell-brightness', 'Brightness behind those panels, from 0.4 to 1.5.'],
    ['--shell-gap', 'Space between the panels, from 0px to 40px.'],
    ['--shell-inset-block', 'Space above and below the panels, from 0px to 64px.'],
    ['--shell-inset-inline', 'Space left and right of the panels, from 0px to 160px.'],
    ['--shell-radius', 'Corner radius of the panels, from 0px to 32px.'],
    ['--shell-border', 'Outline colour of the panels.'],
    ['--shell-shadow', 'Shadow under the panels.'],
    ['--panel-tint', 'Colour of the page and dock panels. Defaults to the shell tint.'],
    ['--panel-opacity', 'Opacity of the page and dock panels. Defaults to the shell opacity.'],
    ['--float-blur', 'Separate blur for floating surfaces, from 0px to 40px. Defaults to the shell blur.'],
    ['--float-shadow', 'Shadow on floating surfaces. Defaults to the regular overlay shadow.'],
    ['--float-tint', 'Colour of dialogs, menus and pickers.'],
    ['--float-opacity', 'How solid dialogs and menus are, from 0% to 100%.'],
    ['--card-sheen', 'Colour of the light fading down from the top edge of a card.'],
    ['--nav-pill-ink', 'Icon colour on the current page in the pill navigation.'],
    ['--canvas-from', 'First colour of the soft gradient behind the panels, used when there is no picture.'],
    ['--canvas-to', 'Last colour of that gradient.'],
    ['--canvas-glow', 'Colour of the soft light in its upper left corner.'],
  ] as const).map(([name, description]) => token('Frame', false)(name, description)),

  token('Status', false)('--ok', 'Success text and icons.'),
  token('Status', false)('--ok-bg', 'Success background.'),
  token('Status', false)('--danger', 'Errors and destructive buttons.'),
  token('Status', false)('--danger-bg', 'Error background.'),
  token('Status', false)('--warning', 'Warnings.'),

  ...(['sm', 'md', 'lg', 'pill', 'control'] as const).map(size => token('Shape', false)('--r-' + size,
    size === 'control' ? 'Corner radius of buttons and fields.' : size === 'pill' ? 'Fully rounded corners.' : 'Corner radius, ' + size + '.')),
  ...(['0-5', '1', '2', '3', '4', '5', '6', '7', '8'] as const).map(step => token('Space', false)('--space-' + step, 'Spacing step ' + step.replace('-', '.') + '.')),
];

export const requiredTokens = themeTokens.filter(item => item.required).map(item => item.name);
