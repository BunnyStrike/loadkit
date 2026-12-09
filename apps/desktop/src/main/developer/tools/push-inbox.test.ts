import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync, statSync, readdirSync, lstatSync, readFileSync, mkdirSync, chmodSync, existsSync, openSync, readSync, closeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createPushInbox, isAppImageHead, checkRecipe } from './push-inbox';

const readHead = (p: string, n: number): Buffer => {
  const fd = openSync(p, 'r');
  try { const b = Buffer.alloc(n); const got = readSync(fd, b, 0, n, 0); return b.subarray(0, got); } finally { closeSync(fd); }
};
const fs = { mkdirSync, chmodSync, readdirSync, lstatSync, readFileSync, readHead, rmSync };
const appImage = (): Buffer => { const b = Buffer.alloc(64); b.set([0x7f, 0x45, 0x4c, 0x46], 0); b.set([0x41, 0x49, 0x02], 8); return b; };
const RECIPE = {
  title: 'Fix the stutter', slug: 'fix-stutter', category: 'patch', riskClass: 'standard',
  steps: [{ kind: 'manual', manualText: 'Turn off the frame limiter.' }], appliesTo: [], provenance: [], verifiedOn: [],
};

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function mk() {
  const root = mkdtempSync(join(tmpdir(), 'lk-inbox-'));
  dirs.push(root);
  let hashed = 0;
  const inbox = createPushInbox({
    dir: join(root, 'inbox'), fs, join,
    hashFile: async (p) => { hashed++; return createHash('sha256').update(readFileSync(p)).digest('hex'); },
  });
  return { inbox, root, hashes: () => hashed };
}

describe('push inbox', () => {
  it('makes 0700 folders on first scan and lists nothing', async () => {
    const { inbox, root } = mk();
    await inbox.scan();
    for (const d of ['inbox', 'inbox/builds', 'inbox/recipes']) expect(statSync(join(root, d)).mode & 0o777).toBe(0o700);
    expect(inbox.state()).toEqual({ inboxPath: join(root, 'inbox'), builds: [], recipes: [] });
  });

  it('accepts a real AppImage and flags everything else, hashing once while unchanged', async () => {
    const { inbox, root, hashes } = mk();
    await inbox.scan();
    const b = join(root, 'inbox', 'builds');
    writeFileSync(join(b, 'loadkit-0.2.0.AppImage'), appImage());
    writeFileSync(join(b, 'script.sh'), '#!/bin/sh\n');
    writeFileSync(join(b, 'fake.AppImage'), 'not an elf at all');
    symlinkSync('/bin/sh', join(b, 'link.AppImage'));
    writeFileSync(join(b, '.hidden.AppImage'), appImage());
    await inbox.scan();
    const byName = Object.fromEntries(inbox.state().builds.map(x => [x.name, x]));
    expect(Object.keys(byName).sort()).toEqual(['fake.AppImage', 'link.AppImage', 'loadkit-0.2.0.AppImage', 'script.sh']);
    expect(byName['loadkit-0.2.0.AppImage']!.valid).toBe(true);
    expect(byName['loadkit-0.2.0.AppImage']!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(byName['script.sh']!.valid).toBe(false);
    expect(byName['fake.AppImage']!.problem).toBe("Isn't an AppImage.");
    expect(byName['link.AppImage']!.problem).toBe('Not a plain file.');
    await inbox.scan();
    expect(hashes()).toBe(1);
  });

  it('checks recipes against the catalog schema and installs nothing', async () => {
    const { inbox, root } = mk();
    await inbox.scan();
    const r = join(root, 'inbox', 'recipes');
    writeFileSync(join(r, 'good.json'), JSON.stringify(RECIPE));
    writeFileSync(join(r, 'bad.json'), JSON.stringify({ ...RECIPE, steps: [] }));
    writeFileSync(join(r, 'broken.json'), '{');
    await inbox.scan();
    const byName = Object.fromEntries(inbox.state().recipes.map(x => [x.name, x]));
    expect(byName['good.json']).toMatchObject({ valid: true, recipeId: 'fix-stutter', title: 'Fix the stutter', steps: 1 });
    expect(byName['bad.json']!.valid).toBe(false);
    expect(byName['broken.json']!.problem).toBe("Isn't valid JSON.");
  });

  it('removes only a name the last scan listed', async () => {
    const { inbox, root } = mk();
    await inbox.scan();
    const b = join(root, 'inbox', 'builds');
    writeFileSync(join(b, 'a.AppImage'), appImage());
    writeFileSync(join(root, 'outside.AppImage'), appImage());
    await inbox.scan();
    expect(inbox.remove('build', '../outside.AppImage')).toBe(false);
    expect(inbox.remove('build', 'nope.AppImage')).toBe(false);
    expect(existsSync(join(root, 'outside.AppImage'))).toBe(true);
    expect(inbox.remove('build', 'a.AppImage')).toBe(true);
    expect(existsSync(join(b, 'a.AppImage'))).toBe(false);
    expect(inbox.state().builds).toEqual([]);
  });
});

describe('isAppImageHead and checkRecipe', () => {
  it('needs the ELF magic and the AppImage type-2 marker', () => {
    expect(isAppImageHead(appImage())).toBe(true);
    const elf = appImage(); elf[10] = 0x01;
    expect(isAppImageHead(elf)).toBe(false);
    expect(isAppImageHead(Buffer.alloc(4))).toBe(false);
  });
  it('a fix needs its problem', () => {
    expect(checkRecipe(JSON.stringify({ ...RECIPE, category: 'fix' })).valid).toBe(false);
  });
});
