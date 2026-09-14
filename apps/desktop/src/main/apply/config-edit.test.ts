import { describe, expect, it } from 'vitest';
import { planConfigEdit, writeConfigEdit } from './config-edit';
import type { StepEntry } from '../../shared/types';
import type { MachineFacts, PlannedChange } from './types';

const facts: MachineFacts = { installDir: '/games/foo' };

const step = (overrides: Partial<StepEntry> = {}): StepEntry => ({
  kind: 'config-edit',
  configPathRoot: 'install-dir',
  configFile: 'options.ini',
  configKey: 'VSync',
  configValue: '0',
  configFormat: 'ini',
  ...overrides,
});

function fakeDeps(files: Record<string, string> = {}) {
  const map = new Map(Object.entries(files));
  return {
    readFile: (p: string) => (map.has(p) ? (map.get(p) as string) : null),
    exists: (p: string) => map.has(p),
  };
}

describe('planConfigEdit — required fields', () => {
  it('returns manual when configFile is missing', () => {
    const r = planConfigEdit(step({ configFile: undefined }), 0, facts, fakeDeps());
    expect(r.status).toBe('manual');
  });

  it('returns manual when configKey is missing', () => {
    const r = planConfigEdit(step({ configKey: undefined }), 0, facts, fakeDeps());
    expect(r.status).toBe('manual');
  });

  it('returns manual when configValue is missing', () => {
    const r = planConfigEdit(step({ configValue: undefined }), 0, facts, fakeDeps());
    expect(r.status).toBe('manual');
  });

  it('returns manual when configFormat is missing', () => {
    const r = planConfigEdit(step({ configFormat: undefined }), 0, facts, fakeDeps());
    expect(r.status).toBe('manual');
  });
});

describe('planConfigEdit — configPathRoot scope', () => {
  it('returns manual for an out-of-scope configPathRoot (prefix-userprofile)', () => {
    const r = planConfigEdit(step({ configPathRoot: 'prefix-userprofile' }), 0, facts, fakeDeps());
    expect(r.status).toBe('manual');
    if (r.status === 'manual') expect(r.reason).toMatch(/configPathRoot/i);
  });

  it('returns manual for steam-userdata root', () => {
    const r = planConfigEdit(step({ configPathRoot: 'steam-userdata' }), 0, facts, fakeDeps());
    expect(r.status).toBe('manual');
  });

  it('returns manual for xdg-config root', () => {
    const r = planConfigEdit(step({ configPathRoot: 'xdg-config' }), 0, facts, fakeDeps());
    expect(r.status).toBe('manual');
  });

  it('returns manual when configPathRoot is missing entirely (never guesses)', () => {
    const r = planConfigEdit(step({ configPathRoot: undefined }), 0, facts, fakeDeps());
    expect(r.status).toBe('manual');
  });
});

describe('planConfigEdit — path traversal guard', () => {
  it('refuses a configFile that escapes the install dir', () => {
    const r = planConfigEdit(step({ configFile: '../../etc/passwd' }), 0, facts, fakeDeps());
    expect(r.status).toBe('refused');
  });

  it('refuses an absolute-looking escape via nested traversal', () => {
    const r = planConfigEdit(step({ configFile: 'sub/../../outside.ini' }), 0, facts, fakeDeps());
    expect(r.status).toBe('refused');
  });
});

describe('planConfigEdit — ini format', () => {
  it('replaces an existing top-level key rather than duplicating it', () => {
    const deps = fakeDeps({ '/games/foo/options.ini': 'VSync=1\nFullscreen=true\n' });
    const r = planConfigEdit(step(), 2, facts, deps);
    expect(r.status).toBe('planned');
    if (r.status !== 'planned') return;
    if (r.change.kind !== 'config-edit') return;
    expect(r.change.before).toBe('VSync=1\nFullscreen=true\n');
    expect(r.change.after).toBe('VSync=0\nFullscreen=true\n');
    // exactly one VSync line — not duplicated
    expect(r.change.after.match(/VSync=/g)).toHaveLength(1);
    expect(r.change.kind).toBe('config-edit');
    expect(r.change.stepIndex).toBe(2);
    expect(r.change.targetPath).toBe('/games/foo/options.ini');
    expect(r.change.summary).toMatch(/VSync/);
    expect(r.change.summary).toMatch(/options\.ini/);
  });

  it('appends a new key that does not exist yet', () => {
    const deps = fakeDeps({ '/games/foo/options.ini': 'Fullscreen=true\n' });
    const r = planConfigEdit(step(), 0, facts, deps);
    expect(r.status).toBe('planned');
    if (r.status !== 'planned') return;
    if (r.change.kind !== 'config-edit') return;
    expect(r.change.after).toContain('Fullscreen=true');
    expect(r.change.after).toContain('VSync=0');
  });

  it('creates a new file with just the key when the file does not exist', () => {
    const r = planConfigEdit(step(), 0, facts, fakeDeps());
    expect(r.status).toBe('planned');
    if (r.status !== 'planned') return;
    if (r.change.kind !== 'config-edit') return;
    expect(r.change.before).toBeNull();
    expect(r.change.after).toBe('VSync=0\n');
  });
});

describe('planConfigEdit — cfg format', () => {
  it('replaces an existing key=value line', () => {
    const deps = fakeDeps({ '/games/foo/game.cfg': 'sensitivity=2.5\nfov=90\n' });
    const r = planConfigEdit(
      step({ configFile: 'game.cfg', configFormat: 'cfg', configKey: 'sensitivity', configValue: '3.0' }),
      0,
      facts,
      deps,
    );
    expect(r.status).toBe('planned');
    if (r.status !== 'planned') return;
    if (r.change.kind !== 'config-edit') return;
    expect(r.change.after).toBe('sensitivity=3.0\nfov=90\n');
  });

  it('appends a new key on a cfg file', () => {
    const deps = fakeDeps({ '/games/foo/game.cfg': 'fov=90\n' });
    const r = planConfigEdit(
      step({ configFile: 'game.cfg', configFormat: 'cfg', configKey: 'sensitivity', configValue: '3.0' }),
      0,
      facts,
      deps,
    );
    expect(r.status).toBe('planned');
    if (r.status !== 'planned') return;
    if (r.change.kind !== 'config-edit') return;
    expect(r.change.after).toBe('fov=90\nsensitivity=3.0\n');
  });
});

describe('planConfigEdit — json format', () => {
  it('sets a top-level key in an existing json file', () => {
    const deps = fakeDeps({ '/games/foo/settings.json': '{\n  "fullscreen": true\n}' });
    const r = planConfigEdit(
      step({ configFile: 'settings.json', configFormat: 'json', configKey: 'vsync', configValue: 'false' }),
      0,
      facts,
      deps,
    );
    expect(r.status).toBe('planned');
    if (r.status !== 'planned') return;
    if (r.change.kind !== 'config-edit') return;
    expect(JSON.parse(r.change.after)).toEqual({ fullscreen: true, vsync: 'false' });
  });

  it('creates a new json file with just the key when the file does not exist', () => {
    const r = planConfigEdit(
      step({ configFile: 'settings.json', configFormat: 'json', configKey: 'vsync', configValue: 'false' }),
      0,
      facts,
      fakeDeps(),
    );
    expect(r.status).toBe('planned');
    if (r.status !== 'planned') return;
    if (r.change.kind !== 'config-edit') return;
    expect(r.change.before).toBeNull();
    expect(JSON.parse(r.change.after)).toEqual({ vsync: 'false' });
  });

  it('sets a dotted key path cleanly (nested object)', () => {
    const deps = fakeDeps({ '/games/foo/settings.json': '{\n  "graphics": {\n    "fullscreen": true\n  }\n}' });
    const r = planConfigEdit(
      step({ configFile: 'settings.json', configFormat: 'json', configKey: 'graphics.vsync', configValue: 'false' }),
      0,
      facts,
      deps,
    );
    expect(r.status).toBe('planned');
    if (r.status !== 'planned') return;
    if (r.change.kind !== 'config-edit') return;
    expect(JSON.parse(r.change.after)).toEqual({ graphics: { fullscreen: true, vsync: 'false' } });
  });

  it('falls back to manual when the existing file is not valid JSON (would otherwise nuke it)', () => {
    const deps = fakeDeps({ '/games/foo/settings.json': '{ not json' });
    const r = planConfigEdit(
      step({ configFile: 'settings.json', configFormat: 'json', configKey: 'vsync', configValue: 'false' }),
      0,
      facts,
      deps,
    );
    expect(r.status).toBe('manual');
    if (r.status === 'manual') expect(r.reason).toMatch(/not valid JSON/i);
  });

  it('falls back to manual when the existing file parses to a JSON array, not an object', () => {
    const deps = fakeDeps({ '/games/foo/settings.json': '[1, 2, 3]' });
    const r = planConfigEdit(
      step({ configFile: 'settings.json', configFormat: 'json', configKey: 'vsync', configValue: 'false' }),
      0,
      facts,
      deps,
    );
    expect(r.status).toBe('manual');
  });

  it('falls back to manual when the existing file parses to a scalar, not an object', () => {
    const deps = fakeDeps({ '/games/foo/settings.json': '42' });
    const r = planConfigEdit(
      step({ configFile: 'settings.json', configFormat: 'json', configKey: 'vsync', configValue: 'false' }),
      0,
      facts,
      deps,
    );
    expect(r.status).toBe('manual');
  });

  it('a MISSING file still plans a fresh object (unchanged behavior — only an existing bad file is manual)', () => {
    const r = planConfigEdit(
      step({ configFile: 'settings.json', configFormat: 'json', configKey: 'vsync', configValue: 'false' }),
      0,
      facts,
      fakeDeps(),
    );
    expect(r.status).toBe('planned');
    if (r.status !== 'planned') return;
    if (r.change.kind !== 'config-edit') return;
    expect(r.change.before).toBeNull();
    expect(JSON.parse(r.change.after)).toEqual({ vsync: 'false' });
  });
});

describe('planConfigEdit — ini/cfg key-prefix collision', () => {
  // The anchored regex (`^\s*<key>\s*=`) must match the WHOLE key up to `=`, not just a prefix
  // of it — otherwise setting `vsync` would corrupt an unrelated `vsync_mode` line (and vice
  // versa). Locks the behavior the code review verified by hand.
  it('setting "vsync" does not touch an existing "vsync_mode" line — appends instead', () => {
    const deps = fakeDeps({ '/games/foo/options.ini': 'vsync_mode=adaptive\n' });
    const r = planConfigEdit(
      step({ configFile: 'options.ini', configFormat: 'ini', configKey: 'vsync', configValue: '0' }),
      0,
      facts,
      deps,
    );
    expect(r.status).toBe('planned');
    if (r.status !== 'planned') return;
    if (r.change.kind !== 'config-edit') return;
    expect(r.change.after).toBe('vsync_mode=adaptive\nvsync=0\n');
  });

  it('setting "vsync_mode" does not touch an existing "vsync" line — appends instead', () => {
    const deps = fakeDeps({ '/games/foo/options.ini': 'vsync=1\n' });
    const r = planConfigEdit(
      step({ configFile: 'options.ini', configFormat: 'ini', configKey: 'vsync_mode', configValue: 'adaptive' }),
      0,
      facts,
      deps,
    );
    expect(r.status).toBe('planned');
    if (r.status !== 'planned') return;
    if (r.change.kind !== 'config-edit') return;
    expect(r.change.after).toBe('vsync=1\nvsync_mode=adaptive\n');
  });
});

describe('planConfigEdit — xml format', () => {
  it('is not automated in v1 — always returns manual with a reason', () => {
    const deps = fakeDeps({ '/games/foo/settings.xml': '<settings><vsync>1</vsync></settings>' });
    const r = planConfigEdit(
      step({ configFile: 'settings.xml', configFormat: 'xml', configKey: 'vsync', configValue: '0' }),
      0,
      facts,
      deps,
    );
    expect(r.status).toBe('manual');
    if (r.status === 'manual') expect(r.reason).toMatch(/xml/i);
  });
});

describe('planConfigEdit — purity', () => {
  it('never calls a write function — deps has no writeFile at all', () => {
    // TypeScript enforces this at the call site (deps type has no writeFile), but assert at
    // runtime too: pass a deps object augmented with a writeFile spy and confirm it's never hit.
    const writeCalls: unknown[] = [];
    const deps = { ...fakeDeps({ '/games/foo/options.ini': 'VSync=1\n' }), writeFile: (...a: unknown[]) => writeCalls.push(a) };
    planConfigEdit(step(), 0, facts, deps);
    expect(writeCalls).toHaveLength(0);
  });
});

describe('writeConfigEdit', () => {
  it('writes change.after to change.targetPath', () => {
    const written: Record<string, string> = {};
    const change: PlannedChange = {
      kind: 'config-edit',
      stepIndex: 0,
      targetPath: '/games/foo/options.ini',
      before: 'VSync=1\n',
      after: 'VSync=0\n',
      summary: 'Set VSync=0 in options.ini',
    };
    writeConfigEdit(change, { writeFile: (p, s) => void (written[p] = s) });
    expect(written['/games/foo/options.ini']).toBe('VSync=0\n');
  });
});
