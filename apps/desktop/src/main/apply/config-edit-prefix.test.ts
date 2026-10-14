// @vitest-environment node
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planConfigEdit } from './config-edit';
import type { StepEntry } from '../../shared/types';

const step = (o: Partial<StepEntry> = {}): StepEntry => ({
  kind: 'config-edit', configPathRoot: 'prefix-userprofile', configFile: 'AppData/Local/X/renderer.ini',
  configKey: 'VSync', configValue: '0', configFormat: 'ini', ...o,
});
const deps = {
  readFile: (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : null),
  exists: (p: string) => existsSync(p),
};

let root: string;
let user: string;
let outside: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'lk-prefix-')));
  user = join(root, 'drive_c', 'users', 'steamuser');
  outside = join(root, 'outside');
  await mkdir(user, { recursive: true });
  await mkdir(outside, { recursive: true });
});
afterEach(() => rm(root, { recursive: true, force: true }));

const facts = () => ({ installDir: join(root, 'game'), prefixUserDir: user });

describe('planConfigEdit prefix-userprofile', () => {
  it('plans an edit of an existing file under the prefix user dir', async () => {
    await mkdir(join(user, 'AppData/Local/X'), { recursive: true });
    await writeFile(join(user, 'AppData/Local/X/renderer.ini'), 'VSync=1\n');
    const r = planConfigEdit(step(), 0, facts(), deps);
    expect(r.status).toBe('planned');
    if (r.status === 'planned' && r.change.kind === 'config-edit') {
      expect(r.change.targetPath).toBe(join(user, 'AppData/Local/X/renderer.ini'));
      expect(r.change.after).toBe('VSync=0\n');
    }
  });

  it('waits for the first launch when the file does not exist', () => {
    expect(planConfigEdit(step(), 0, facts(), deps)).toEqual({
      status: 'waiting', reason: 'Launch the game once so it creates its settings.' });
  });

  it('is manual without a prefix user dir', () => {
    const r = planConfigEdit(step(), 0, { installDir: join(root, 'game') }, deps);
    expect(r.status).toBe('manual');
  });

  it('refuses a .. escape', () => {
    const r = planConfigEdit(step({ configFile: '../../../../outside/x.ini' }), 0, facts(), deps);
    expect(r.status).toBe('refused');
  });

  it('refuses a symlinked directory pointing outside, and creates nothing there', async () => {
    await mkdir(join(user, 'AppData'), { recursive: true });
    await symlink(outside, join(user, 'AppData/Local'));
    await mkdir(join(outside, 'X'), { recursive: true });
    await writeFile(join(outside, 'X/renderer.ini'), 'VSync=1\n');
    expect(planConfigEdit(step(), 0, facts(), deps).status).toBe('refused');
    await rm(join(outside, 'X/renderer.ini'));
    expect(planConfigEdit(step(), 0, facts(), deps).status).toBe('refused');
    expect(existsSync(join(outside, 'X/renderer.ini'))).toBe(false);
  });

  it('refuses a symlinked file pointing outside', async () => {
    await mkdir(join(user, 'AppData/Local/X'), { recursive: true });
    await writeFile(join(outside, 'real.ini'), 'VSync=1\n');
    await symlink(join(outside, 'real.ini'), join(user, 'AppData/Local/X/renderer.ini'));
    expect(planConfigEdit(step(), 0, facts(), deps).status).toBe('refused');
  });

  it('accepts a prefix user dir reached through a symlink (the canonical root is compared)', async () => {
    const link = join(root, 'link');
    await symlink(user, link);
    await mkdir(join(user, 'AppData/Local/X'), { recursive: true });
    await writeFile(join(user, 'AppData/Local/X/renderer.ini'), 'VSync=1\n');
    const r = planConfigEdit(step(), 0, { installDir: root, prefixUserDir: link }, deps);
    expect(r.status).toBe('planned');
  });
});

describe('unreadable paths', () => {
  it('reports a symlink loop as unreadable, not as an escape', async () => {
    await symlink(join(user, 'loop'), join(user, 'loop'));
    const r = planConfigEdit(step({ configFile: 'loop/x.ini' }), 0, facts(), deps);
    expect(r.status).toBe('refused');
    if (r.status === 'refused') expect(r.reason).toMatch(/can't be read/);
  });
});
