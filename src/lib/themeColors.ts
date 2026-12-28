import { DESIGN_TOKENS } from '@/lib/ar/experienceConfig';

type ColorName = keyof typeof DESIGN_TOKENS.colors;

/** Theme-aware colors for inline styles. Canvas, SVG attributes and three.js need DESIGN_TOKENS hex values. */
export const THEME = Object.fromEntries(
  Object.keys(DESIGN_TOKENS.colors).map((name) => [
    name,
    `var(--loota-ar-${name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()})`,
  ])
) as Record<ColorName, string>;
