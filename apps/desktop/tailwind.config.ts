import type { Config } from 'tailwindcss';
export default {
  content: ['./src/renderer/**/*.{ts,tsx,html}'],
  theme: { extend: {
    colors: { bg: 'var(--bg)', surface: 'var(--surface)', fg: 'var(--fg)', primary: 'var(--primary)' },
    spacing: { overscan: 'var(--overscan)' },
    fontSize: { base: 'var(--font-base)' },
  } },
  plugins: [],
} satisfies Config;
