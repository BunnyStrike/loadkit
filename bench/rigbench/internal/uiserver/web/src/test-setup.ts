// Loaded by vitest before every test file (see vite.config.ts's
// test.setupFiles). It registers jest-dom's matchers (toBeInTheDocument, and
// friends) globally so component tests in later tasks do not each import
// this themselves.
import '@testing-library/jest-dom/vitest';

// Testing Library's auto-cleanup normally hooks a global `afterEach`, but
// this project runs vitest without `test.globals: true` (test files import
// their own `describe`/`it`), so that global never exists and DOM from one
// test's render() would otherwise still be mounted for the next. A screen
// with more than one test - e.g. NewRun's two tests both rendering a
// <select aria-label="game"> - would then see duplicate elements and fail
// on a false ambiguity, not a real bug. Register cleanup explicitly instead.
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => {
  cleanup();
});
