// Tailwind v4 defines theme tokens in CSS (see src/index.css's @theme
// block), not here - so this file has almost nothing left to do. It exists
// only to keep the set of scanned files explicit rather than relying purely
// on v4's automatic content detection, and as the place a future safelist or
// plugin would go rather than growing index.css into something it is not.
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
};
