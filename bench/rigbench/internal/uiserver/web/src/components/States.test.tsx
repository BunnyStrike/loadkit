import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ErrorState } from './States';

// Regression test for 2026-08-09 whole-branch review, finding 2:
// profile.noRunsError (internal/profile/profile.go) builds a deliberately
// multi-line message - one line per device/platform pair the index actually
// holds - specifically so an operator can see what to pass instead of just
// "no runs". Before this test existed, ErrorState rendered that message
// through a plain `<div>` with no `white-space` rule, so the browser
// collapsed every newline and the operator saw one run-on sentence instead
// of a list. This asserts the CSS class that prevents that collapse is
// actually present, not just that the text made it into the DOM (a plain
// textContent check would pass either way - HTML whitespace collapse is a
// rendering behavior, not something jsdom's textContent reflects).
describe('ErrorState', () => {
  it('preserves line breaks in a multi-line message', () => {
    render(<ErrorState message={'profile: no runs for device dev platform plat; the index holds runs for:\n  dev / plat-old   21 runs'} />);
    const alert = screen.getByRole('alert');
    expect(alert.className).toMatch(/\bwhitespace-pre-wrap\b/);
  });
});
