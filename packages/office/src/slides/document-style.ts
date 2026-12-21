import { z } from 'zod';

export const designFonts = ['DM Sans', 'Space Grotesk', 'System Sans', 'System Serif', 'System Rounded', 'Mono'] as const;
const hex = z.string().trim().regex(/^#[0-9a-fA-F]{6}$/u, 'Use a six-digit hex color such as #1f6f4a.');
const font = z.enum(designFonts);
export const styleColors = z.strictObject({
  primary: hex, accent: hex, background: hex, surface: hex, ink: hex, muted: hex, border: hex,
});
export const styleGuide = z.strictObject({
  colors: styleColors,
  fonts: z.strictObject({ display: font, body: font }),
  radius: z.number().int().min(0).max(40),
  spacing: z.number().int().min(3).max(8),
  tone: z.string().trim().max(600),
});
export type StyleGuide = z.infer<typeof styleGuide>;
export const defaultStyleGuide: StyleGuide = {
  colors: { primary: '#1f2a24', accent: '#5b8c51', background: '#f6f3ec', surface: '#ffffff', ink: '#1c1f1d', muted: '#6b716c', border: '#e4ded2' },
  fonts: { display: 'Space Grotesk', body: 'DM Sans' }, radius: 16, spacing: 4,
  tone: 'Calm, confident and warm. Short, specific copy.',
};
export const stylePatch = z.strictObject({
  colors: styleColors.partial().optional(), fonts: styleGuide.shape.fonts.partial().optional(),
  radius: styleGuide.shape.radius.optional(), spacing: styleGuide.shape.spacing.optional(), tone: styleGuide.shape.tone.optional(),
});
