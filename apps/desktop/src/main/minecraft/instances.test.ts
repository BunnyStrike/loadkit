import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readInstances } from './instances';

const fs = (tree: Record<string, string[]>, files: Record<string, string>) => ({
  listDirs: (p: string) => tree[p] ?? [],
  readText: (p: string) => files[p] ?? null,
});

describe('readInstances', () => {
  it('reads id, display name and worlds', () => {
    const out = readInstances('/i', fs(
      { '/i': ['vanilla'], '/i/vanilla/minecraft/saves': ['MyBase', 'Creative'] },
      { '/i/vanilla/instance.cfg': 'name=Vanilla 1.21\niconKey=default\n' },
    ));
    expect(out).toEqual([
      { id: 'vanilla', name: 'Vanilla 1.21', iconKey: 'default', worlds: ['Creative', 'MyBase'] },
    ]);
  });

  // The directory name is the instance ID Prism's --launch expects. A cfg with no `name`
  // must still yield a launchable instance, or one malformed file hides a working install.
  it('falls back to the directory name when instance.cfg has no name', () => {
    const out = readInstances('/i', fs({ '/i': ['weird'] }, { '/i/weird/instance.cfg': 'iconKey=x\n' }));
    expect(out[0]).toMatchObject({ id: 'weird', name: 'weird' });
  });

  it('falls back to the directory name when name is present but empty', () => {
    const out = readInstances('/i', fs({ '/i': ['blank'] }, { '/i/blank/instance.cfg': 'name=\n' }));
    expect(out[0].name).toBe('blank');
  });

  it('skips a directory with no instance.cfg rather than inventing an instance', () => {
    expect(readInstances('/i', fs({ '/i': ['junk'] }, {}))).toEqual([]);
  });

  // Observed on the real device: instances/ contains a `.tmp` working directory alongside the
  // real instances. A scanner that trusts the listing reports a phantom `.tmp` instance.
  it('skips the .tmp working directory Prism keeps beside real instances', () => {
    const out = readInstances('/i', fs(
      { '/i': ['.tmp', 'real'] },
      { '/i/real/instance.cfg': 'name=Real\n' },
    ));
    expect(out.map((i) => i.id)).toEqual(['real']);
  });

  it('returns an instance with no worlds rather than throwing', () => {
    const out = readInstances('/i', fs({ '/i': ['fresh'] }, { '/i/fresh/instance.cfg': 'name=Fresh\n' }));
    expect(out[0].worlds).toEqual([]);
  });

  it('sorts worlds so the hub order is stable across refreshes', () => {
    const out = readInstances('/i', fs(
      { '/i': ['a'], '/i/a/minecraft/saves': ['zed', 'alpha'] },
      { '/i/a/instance.cfg': 'name=A\n' },
    ));
    expect(out[0].worlds).toEqual(['alpha', 'zed']);
  });

  // The plan specified `.minecraft/saves`, inherited from MultiMC. The real device uses
  // `minecraft/saves`. Pinned so a "tidy-up" back to the dotted path fails loudly here rather
  // than silently reporting every instance as having no worlds.
  it('reads saves from minecraft/saves, NOT .minecraft/saves', () => {
    const out = readInstances('/i', fs(
      { '/i': ['a'], '/i/a/.minecraft/saves': ['WrongPath'] },
      { '/i/a/instance.cfg': 'name=A\n' },
    ));
    expect(out[0].worlds).toEqual([]);
  });

  // Two instances on the operator's machine both carry name=26.2 while their directories differ.
  // Both must survive with distinct ids; de-duplicating by name would silently drop one.
  it('keeps two instances that share a display name, distinguished by id', () => {
    const out = readInstances('/i', fs(
      { '/i': ['26.2', '26.2(1)'] },
      { '/i/26.2/instance.cfg': 'name=26.2\n', '/i/26.2(1)/instance.cfg': 'name=26.2\n' },
    ));
    expect(out.map((i) => i.id)).toEqual(['26.2', '26.2(1)']);
    expect(out.map((i) => i.name)).toEqual(['26.2', '26.2']);
  });
});

describe('readInstances against the real captured instance.cfg', () => {
  // Not an invented string: a byte-for-byte copy off the operator's Steam Machine. See
  // __fixtures__/README.md for provenance. This is what proves the parser survives a real
  // file — the [General] header, empty values, and values containing '=' (Env={}).
  const real = readFileSync(join(__dirname, '__fixtures__', 'instance-vanilla', 'instance.cfg'), 'utf8');

  it('parses the real file past its [General] header', () => {
    const out = readInstances('/i', fs(
      { '/i': ['26.2'], '/i/26.2/minecraft/saves': ['New World'] },
      { '/i/26.2/instance.cfg': real },
    ));
    expect(out).toEqual([
      { id: '26.2', name: '26.2', iconKey: 'default', worlds: ['New World'] },
    ]);
  });

  it('never turns the section header into a key', () => {
    expect(real).toContain('[General]');
    const out = readInstances('/i', fs({ '/i': ['26.2'] }, { '/i/26.2/instance.cfg': real }));
    expect(out[0].name).not.toContain('[');
  });
});
