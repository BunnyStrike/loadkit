import type { Config } from 'tailwindcss';
export default {
  content: ['./src/renderer/**/*.{ts,tsx,html}'],
  theme: {
    extend: {
      colors: {
        ink: 'var(--ink)',
        bg: 'var(--bg)',
        surface: 'var(--surface)',
        'surface-2': 'var(--surface-2)',
        fg: 'var(--fg)',
        muted: 'var(--muted)',
        'muted-2': 'var(--muted-2)',
        line: 'var(--line)',
        'line-strong': 'var(--line-strong)',
        accent: 'var(--accent)',
        'accent-ink': 'var(--accent-ink)',
        'accent-soft': 'var(--accent-soft)',
        info: 'var(--info)',
        primary: 'var(--primary)',
      },
      fontFamily: {
        display: 'var(--font-display)',
        body: 'var(--font-body)',
      },
      spacing: { overscan: 'var(--overscan)', shell: 'var(--pad-shell)', header: 'var(--header-h)' },
      fontSize: { base: 'var(--font-base)' },
      borderRadius: { DEFAULT: 'var(--radius)', tile: 'var(--radius)', sm2: 'var(--radius-sm)' },
    },
  },
  plugins: [],
} satisfies Config;
