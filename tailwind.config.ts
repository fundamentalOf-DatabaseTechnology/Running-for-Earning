import type { Config } from 'tailwindcss';
import rrPreset from './src/client/components/styles/tailwind.preset';

export default {
  presets: [rrPreset as Config],
  content: ['./index.html', './src/client/**/*.{ts,tsx}'],
} satisfies Config;
