/**
 * Design tokens as a Tailwind 3.4 preset (mapped from the mockup's tailwind.config).
 * Doc §7 names `tokens.css` but defines no values, so the mockup palette is the source.
 *
 * Usage in tailwind.config.ts:
 *   import rrPreset from './src/client/components/styles/tailwind.preset';
 *   export default { presets: [rrPreset], content: ['./index.html', './src/client/**\/*.{ts,tsx}'] };
 */
import type { Config } from 'tailwindcss';

const preset: Partial<Config> = {
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },
      colors: {
        // Brand (indigo). Components use Tailwind's built-in indigo-* which equals these values;
        // `brand-*` is provided for new code.
        brand: { 50: '#eef2ff', 100: '#e0e7ff', 500: '#6366f1', 600: '#4f46e5', 700: '#4338ca', 900: '#1e1b4b' },
        // Accent used for points/"PTS" highlights and the Browse Rewards CTA.
        volt: { 400: '#a3e635', 500: '#84cc16' },
      },
      keyframes: {
        'fade-slide-up': {
          from: { opacity: '0', transform: 'translateY(10px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
      },
      animation: {
        enter: 'fade-slide-up 0.25s ease-out both',
      },
    },
  },
};

export default preset;
