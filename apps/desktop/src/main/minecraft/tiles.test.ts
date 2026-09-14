import { describe, expect, it } from 'vitest';
import { tileShortcutSpec } from './tiles';

const prism = {
  id: 'prism-launcher', name: 'Prism Launcher', url: '', category: 'Games', art: {},
  sources: [{ platform: 'linux', runnerType: 'flatpak', installSource: 'org.prismlauncher.PrismLauncher' }],
} as never;

describe('tileShortcutSpec', () => {
  it('builds a shortcut that boots straight into the world', () => {
    const spec = tileShortcutSpec(
      { instanceId: 'vanilla', name: 'My Base', target: { kind: 'world', world: 'MyBase' } },
      prism, '/home/deck',
    );
    expect(spec.exe).toBe('/usr/bin/flatpak');
    expect(spec.launchOptions)
      .toBe('run -- org.prismlauncher.PrismLauncher --launch vanilla --world MyBase');
  });

  // The tile is named for what the player pinned, not for the launcher — a Steam library full
  // of entries called "Prism Launcher" is exactly the non-console experience this replaces.
  it('names the shortcut after the tile, not after Prism', () => {
    const spec = tileShortcutSpec(
      { instanceId: 'vanilla', name: 'My Base', target: { kind: 'world', world: 'MyBase' } },
      prism, '/home/deck',
    );
    expect(spec.name).toBe('My Base');
  });

  // LaunchOptions is a single space-joined string that Steam re-splits into argv. A world name
  // with a space — "My Base" is an entirely ordinary thing to call a world — must survive as ONE
  // argument, not split into two, or the tile silently opens the wrong thing (or nothing).
  it('quotes a world name containing a space so Steam does not split it into two args', () => {
    const spec = tileShortcutSpec(
      { instanceId: 'vanilla', name: 'My Base', target: { kind: 'world', world: 'My Base' } },
      prism, '/home/deck',
    );
    expect(spec.launchOptions)
      .toBe('run -- org.prismlauncher.PrismLauncher --launch vanilla --world "My Base"');
  });

  // Server addresses are user-typed and the more hostile input: this one carries a space, an
  // embedded double quote, AND a trailing backslash — an attempt at smuggling a second flag
  // (`--launch other`) past the quoted span. Escaping must neutralize all three at once so the
  // quote can never close early and hand Steam a bare, unquoted `--launch other` token.
  it('quotes and escapes a hostile server address so it cannot break out of its quoted span', () => {
    const spec = tileShortcutSpec(
      {
        instanceId: 'vanilla', name: 'Hostile',
        target: { kind: 'server', address: 'evil" --launch other\\' },
      },
      prism, '/home/deck',
    );
    expect(spec.launchOptions).toBe(
      'run -- org.prismlauncher.PrismLauncher --launch vanilla --server "evil\\" --launch other\\\\"',
    );
  });

  // A value can need quoting for a quote/backslash alone, with NO whitespace present — this
  // exercises that detection independent of the whitespace case above.
  it('quotes a world name containing a quote and a backslash even with no whitespace', () => {
    const spec = tileShortcutSpec(
      { instanceId: 'vanilla', name: 'Odd', target: { kind: 'world', world: 'a"b\\c' } },
      prism, '/home/deck',
    );
    expect(spec.launchOptions)
      .toBe('run -- org.prismlauncher.PrismLauncher --launch vanilla --world "a\\"b\\\\c"');
  });

  // Fail closed: a raw newline has no defined meaning inside a single-line LaunchOptions string
  // regardless of quoting, so refuse it outright rather than silently embed one.
  it('refuses a world name containing a raw newline instead of embedding it unescaped', () => {
    expect(() =>
      tileShortcutSpec(
        { instanceId: 'vanilla', name: 'Bad', target: { kind: 'world', world: 'line1\nline2' } },
        prism, '/home/deck',
      ),
    ).toThrow(/control character/);
  });
});
