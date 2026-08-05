import { describe, expect, it } from 'vitest';
import { pushArtwork, removeArtwork, ART_VERSION, type ArtworkDeps } from './artwork';

/** `disk` is the ON-DISK state, shared across calls when a test passes its own set: a second
 *  `deps()` over the same set is a LATER RUN on the same machine (files the first run wrote are
 *  still there), which is the state the retry path actually has to cope with. A fresh set per
 *  call — the old default everywhere — makes every run look like a clean install and quietly
 *  skips the "some slots already succeeded" case entirely. */
function deps(existing: string[] = [], disk: Set<string> = new Set(existing)) {
  for (const p of existing) disk.add(p);
  const d = {
    written: [] as string[], removed: [] as string[], encodings: [] as string[],
    // The version stamp is an internal bookkeeping write through the same `write` primitive as
    // real art files, but it's a DIFFERENT thing to assert about — tracked in its own array
    // rather than either mixed into `written` (which pollutes exact-equality checks on art
    // files) or silently dropped (which would make the stamp write itself untestable).
    stampWrites: [] as string[],
    fetchBuf: async (_url: string) => Buffer.from('x'),
    toJpeg: (b: Buffer) => { d.encodings.push('jpeg'); return b; },
    toPng: (b: Buffer) => { d.encodings.push('png'); return b; },
    write: (p: string) => {
      disk.add(p); // a written file IS on disk from here on, for this run and any later one
      (p.includes('.loadkit-art-') ? d.stampWrites : d.written).push(p);
    },
    exists: (p: string) => disk.has(p),
    remove: (p: string) => { d.removed.push(p); },
  };
  return d as ArtworkDeps & typeof d;
}

const full = {
  'cover-2:3': { url: 'c' }, 'capsule-wide': { url: 'k' },
  'hero-wide': { url: 'h' }, 'logo-transparent': { url: 'l' },
};

describe('pushArtwork', () => {
  it('writes the CAPSULE (not the hero) to <id>.jpg', async () => {
    const d = deps();
    await pushArtwork('/grid', '42', full, d);
    expect(d.written).toContain('/grid/42.jpg');
    expect(d.written).toContain('/grid/42_hero.jpg');
    expect(d.written).toContain('/grid/42p.jpg');
    // Only the logo is PNG — extension matches encoding, and alpha survives.
    expect(d.written).toContain('/grid/42_logo.png');
  });

  // The hero is ~3.1:1 and <id>.jpg is Steam's ~2.14:1 capsule slot. Writing the hero there
  // was the original defect: every shortcut got a wrong-ratio capsule.
  it('does NOT fall back to the hero for the capsule slot', async () => {
    const d = deps();
    await pushArtwork('/grid', '42', { 'hero-wide': { url: 'h' } }, d);
    expect(d.written).toEqual(['/grid/42_hero.jpg']);
  });

  // JPEG has no alpha. asset-resolver flagged this as a known defect and it stayed live.
  it('encodes the logo as PNG so transparency survives', async () => {
    const d = deps();
    await pushArtwork('/grid', '42', { 'logo-transparent': { url: 'l' } }, d);
    expect(d.encodings).toEqual(['png']);
  });

  // The icon slot: no icon was ever written before this fix, so shortcuts showed Steam's
  // generic placeholder. PNG, because icons commonly carry alpha.
  it('writes the icon to <id>_icon.png, PNG-encoded', async () => {
    const d = deps();
    await pushArtwork('/grid', '42', { icon: { url: 'i' } }, d);
    expect(d.written).toEqual(['/grid/42_icon.png']);
    expect(d.encodings).toEqual(['png']);
  });

  // Finding 1 (review): the stamp write itself had no direct coverage — a regression that
  // silently disabled it would leave every other test green. Assert it explicitly.
  it('writes the version stamp once a run completes with no warnings', async () => {
    const d = deps();
    await pushArtwork('/grid', '42', full, d);
    expect(d.stampWrites).toEqual([`/grid/.loadkit-art-42-${ART_VERSION}`]);
  });

  // Critical finding (whole-branch review): the stamp used to be per GRID DIRECTORY, but every
  // Steam user has ONE grid dir for their whole library and pushArtwork runs once per SHORTCUT.
  // refreshArtwork loops the catalog against that same dir, so shortcut #1 repaired its slots
  // and stamped the directory — and every later shortcut then saw current=true and skipped each
  // slot whose file already existed, which is precisely the ART_VERSION-1 wrong-ratio capsule
  // and JPEG logo still on disk. Pinned at this level: a stamp for one gridId must NOT suppress
  // the repair of a DIFFERENT gridId's stale files in the same directory.
  it('a stamp for one shortcut does NOT mark a sibling shortcut in the same grid dir repaired', async () => {
    // gid 42 is repaired and stamped; gid 99 still holds its stale (v1-era) capsule.
    const d = deps([`/grid/.loadkit-art-42-${ART_VERSION}`, '/grid/99.jpg']);
    await pushArtwork('/grid', '99', { 'capsule-wide': { url: 'k' } }, d);
    expect(d.written).toContain('/grid/99.jpg');
    expect(d.stampWrites).toEqual([`/grid/.loadkit-art-99-${ART_VERSION}`]);
  });

  // Finding 2 (review): the stamp used to be written unconditionally, even when a slot's fetch
  // threw. That permanently marks the directory "current" — so a transient network blip on ONE
  // slot during the one-shot forced re-push would leave that slot on the OLD mapping forever,
  // reintroducing defect 1 with no recovery short of deleting the stamp by hand.
  it('does NOT stamp a run with a warning, so a later call retries the failed slot', async () => {
    // ONE machine's grid dir, carried across both runs — the retry has to cope with 3 of the 4
    // slots ALREADY on disk from the failed run, which a fresh deps() per call never exercised.
    const disk = new Set<string>();
    const flaky = deps([], disk);
    flaky.fetchBuf = async (url: string) => {
      if (url === 'k') throw new Error('network blip'); // capsule-wide's fetch fails
      return Buffer.from('x');
    };
    const warnings = await pushArtwork('/grid', '42', full, flaky);
    expect(warnings.length).toBeGreaterThan(0);
    expect(flaky.stampWrites).toEqual([]); // NOT stamped — stays eligible for retry
    // Three slots succeeded and are on disk; the capsule is the one that is missing.
    expect(flaky.written.sort()).toEqual(['/grid/42_hero.jpg', '/grid/42_logo.png', '/grid/42p.jpg']);
    expect(disk.has('/grid/42.jpg')).toBe(false);

    // A later run on that SAME directory sees no stamp (current=false), so it re-pushes every
    // slot — the three that already exist AND the one that failed — and this time it stamps.
    // Re-touching the three is deliberate (correctness over efficiency): with no stamp there is
    // no record of which of them were written by the CURRENT mapping.
    const retry = deps([], disk);
    const warnings2 = await pushArtwork('/grid', '42', full, retry);
    expect(warnings2).toEqual([]);
    expect(retry.written.sort()).toEqual(
      ['/grid/42.jpg', '/grid/42_hero.jpg', '/grid/42_logo.png', '/grid/42p.jpg']);
    expect(retry.stampWrites).toEqual([`/grid/.loadkit-art-42-${ART_VERSION}`]);

    // And the run AFTER that is free: the stamp is now current and every file exists.
    const settled = deps([], disk);
    expect(await pushArtwork('/grid', '42', full, settled)).toEqual([]);
    expect(settled.written).toEqual([]);
    expect(settled.stampWrites).toEqual([]);
  });

  it('skips a target that is already current, but re-pushes a stale one', async () => {
    const cur = deps([`/grid/42p.jpg`, `/grid/.loadkit-art-42-${ART_VERSION}`]);
    await pushArtwork('/grid', '42', { 'cover-2:3': { url: 'c' } }, cur);
    expect(cur.written).toEqual([]);

    // Same file present, but stamped by an older writer: the wrong-ratio capsule and the
    // flattened logo live here. Without this, no existing install is ever repaired.
    const stale = deps([`/grid/42p.jpg`]);
    await pushArtwork('/grid', '42', { 'cover-2:3': { url: 'c' } }, stale);
    expect(stale.written).toContain('/grid/42p.jpg');
  });

  it('never emits a src for a ref-only asset (nothing to fetch server-side)', async () => {
    const d = deps();
    await pushArtwork('/grid', '42', { 'cover-2:3': { ref: 'sgdb:1' } }, d);
    expect(d.written).toEqual([]);
  });
});

describe('removeArtwork', () => {
  it('deletes both the new .png names and the legacy .jpg ones', () => {
    const d = deps();
    removeArtwork('/grid', '42', '999', d);
    for (const f of ['42p.png', '42.png', '42_hero.png', '42_logo.png', '42_icon.png', '999.png',
                     '42p.jpg', '42.jpg', '42_hero.jpg', '42_logo.jpg', '42_icon.jpg', '999.jpg']) {
      expect(d.removed).toContain(`/grid/${f}`);
    }
  });

  // The per-shortcut stamp is this shortcut's bookkeeping — it goes when its art goes, or a grid
  // dir accumulates one orphan dotfile per shortcut the user ever removed.
  it("deletes this shortcut's own version stamp too", () => {
    const d = deps();
    removeArtwork('/grid', '42', '999', d);
    expect(d.removed).toContain(`/grid/.loadkit-art-42-${ART_VERSION}`);
  });
});
