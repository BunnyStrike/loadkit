// Pure keyboard-shortcut matcher for desktop mode. Kept separate from the DOM (App.tsx owns the
// actual `keydown` listener and event-target inspection) so the matching rules are unit-testable
// without a browser environment.
export type ShortcutAction = { kind: 'focus-search' };

/**
 * Desktop-only, couch-safe shortcut matching:
 * - `isTrusted:false` (InputBridge's synthetic gamepad-driven keydowns) never match — real
 *   hardware keyboard only. Unlike the global Escape handler in App.tsx, shortcuts must NOT
 *   fire from a gamepad `back`/button-mapped synthetic key.
 * - Ctrl+F / Cmd+F focuses search — and is allowed even while a text input has focus, since it's
 *   the search hotkey itself (there's nothing to "corrupt" by jumping focus to the search field).
 * - Any other letter is ignored, and doubly so while typing in a text input (typing "f" must
 *   type an "f", not trigger a shortcut).
 * - Escape (and everything else) is ignored here — the existing Escape/route-pop effect in
 *   App.tsx owns that key.
 */
export function matchShortcut(e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  isTrusted: boolean;
  // Unused by the current focus-search-only rule set (Ctrl/Cmd+F is allowed from a text input
  // regardless). Accepted now because a future letter-jump shortcut (a bare letter jumping to
  // the first tile starting with it) needs to gate on this — plain letters must stay inert while
  // typing in a field — and threading it through the call site now keeps that addition to just
  // this function's body.
  targetIsTextInput: boolean;
}): ShortcutAction | null {
  if (!e.isTrusted) return null;
  if (!e.ctrlKey && !e.metaKey) return null;
  if (e.key.toLowerCase() === 'f') return { kind: 'focus-search' };
  return null;
}
