import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

// The other 23 apps under apps/ get their config from eslint-config-next, which is unusable here:
// loadkit-desktop is Electron + Vite, not Next, so @next/next's page-directory rules have nothing to
// bind to. This config is assembled from the same underlying pieces eslint-config-next 16.2.9
// composes, so a defect fails here exactly as it would in a sibling app:
//
//   ...tseslint.configs.recommended    == next's "typescript-eslint/base" + "/eslint-recommended" + "/recommended"
//   reactHooks.configs.flat.recommended == next's react-hooks block (verified rule-for-rule identical)
//
// Parity, not a higher bar, is the point. eslint-config-next does NOT layer @eslint/js's
// `js.configs.recommended` on top, so this config does not either — adding it would hold the one
// app that was never linted to a stricter standard than the 23 that always were. Raising the bar is
// a separate, fleet-wide decision.
//
// Why this file exists at all: lint is the ONLY check in the verify gate that sees the React hooks
// rules (rules-of-hooks, exhaustive-deps, and the react-compiler set). loadkit-desktop had no `lint`
// script and no config, so `turbo run lint` silently skipped it and none of src/renderer had ever
// been linted. Added 2026-09-09.
//
// Three source roots, three environments (see tsconfig.json / tsconfig.node.json):
//   src/main     — Electron main process, node globals
//   src/preload  — preload bridge, node globals
//   src/renderer — React UI, browser globals; the only root react-hooks runs on
//   src/shared   — isomorphic, assumes no environment globals
const eslintConfig = defineConfig([
  globalIgnores(["out/**", "dist/**", "release/**", "build/**"]),

  ...tseslint.configs.recommended,

  // Node: main process, preload, and build tooling.
  {
    files: [
      "src/main/**/*.{ts,tsx}",
      "src/preload/**/*.{ts,tsx}",
      "scripts/**/*.ts",
      "device-suite/**/*.ts",
      "recipe-checks/**/*.ts",
      "electron.vite.config.ts",
      "vitest.config.ts",
    ],
    languageOptions: { globals: { ...globals.node } },
  },

  // Renderer: React + browser. react-hooks is scoped to this root because main/preload hold no
  // components; `configs.recommended` is the legacy eslintrc shape (plugins as an array of strings)
  // and crashes flat config on load, so this uses `configs.flat.recommended` — the same rule set.
  {
    files: ["src/renderer/**/*.{ts,tsx}"],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    extends: [reactHooks.configs.flat.recommended],
  },

  // Tests run under vitest with `globals: true` (vitest.config.ts) in a jsdom environment.
  {
    files: ["**/*.test.{ts,tsx}", "vitest.setup.ts"],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser, ...globals.vitest },
    },
  },

  {
    // Operator decision 2026-09-05: `any` is a warning, not an error, so `pnpm lint` gates on real
    // defects while the backlog exists (revealed-creator alone had 549 sites when the crash that hid
    // them was fixed in 083b5469). It still shows up; fix them as you touch them. Nothing else is
    // downgraded, and a rule disabled outright must be recorded in CLAUDE.md, not silently here.
    //
    // no-unused-vars is warn for the same reason of parity, not leniency: eslint-config-next's own
    // final block downgrades it, so it is a warning in all 23 sibling apps.
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": "warn",
    },
  },
]);

export default eslintConfig;
