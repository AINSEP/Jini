/**
 * The design-system token contract: every token a theme.css can set, in one list.
 * The package validator (src/shared/theme-package.ts), the "What a design system needs" dialog
 * and the downloadable template all read this list, so they can never disagree.
 * Required tokens are the identity of a design system. Every other token falls back to the
 * default design system, then to Jini's own default theme.
 */
export type ThemeTokenGroup = 'Type' | 'Colour' | 'Accent' | 'Sidebar' | 'Status' | 'Shape' | 'Space';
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

  must('Accent')('--highlight', 'The one brand colour. The owner can replace it under Accent colour.'),
  must('Accent')('--highlight-ink', 'Text on the brand colour. Black or white, whichever reads better.'),
  token('Accent', false)('--accent-text', 'Text that uses the brand colour.'),
  token('Accent', false)('--accent-dim', 'A soft tint of the brand colour.'),

  token('Sidebar', false)('--nav-bg', 'Sidebar and top bar background.'),
  token('Sidebar', false)('--nav-border', 'Line between the sidebar, the top bar and the page.'),
  token('Sidebar', false)('--nav-active-bg', 'Background of the current page in the sidebar.'),
  token('Sidebar', false)('--nav-active-fg', 'Text of the current page in the sidebar.'),
  token('Sidebar', false)('--nav-active-marker', 'Marker beside the current page in the sidebar.'),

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
