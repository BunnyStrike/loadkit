import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readZip } from './zip';

/** Verifies the hand-rolled parser against a REAL archive, using the system `unzip` as an
 *  independent oracle.
 *
 *  Why this exists: `zip.test.ts` builds its own fixtures with its own writer, so a parser and a
 *  fixture-builder that share a misunderstanding would agree with each other perfectly and both
 *  be wrong. This is the check that the parser matches what actual zip tools produce.
 *
 *  SKIPPED unless REAL_ZIP points at a real archive, because the file is several megabytes and
 *  does not belong in the repo. To run it:
 *
 *    curl -L -o /tmp/MarkerPatch.zip \
 *      https://github.com/Wemino/MarkerPatch/releases/download/2.6.0/MarkerPatch.zip
 *    REAL_ZIP=/tmp/MarkerPatch.zip pnpm --filter @novalite/loadkit-desktop exec \
 *      vitest run src/main/apply/zip.real.test.ts
 *
 *  Last run 2026-08-27 against MarkerPatch 2.6.0: 61/61 entries agreed with `unzip -l` on name
 *  and size, and MarkerPatch.ini + dinput8.dll were byte-identical to `unzip -p`. */
const ZIP = process.env.REAL_ZIP;
const canRun = !!ZIP && existsSync(ZIP);

describe.skipIf(!canRun)('readZip against a real archive', () => {
  it('agrees with the system unzip on every entry name and size', () => {
    const buf = readFileSync(ZIP!);
    const mine = readZip(buf);

    const listing = execFileSync('unzip', ['-l', ZIP!], { encoding: 'utf8' });
    const theirs = new Map<string, number>();
    for (const line of listing.split('\n')) {
      const m = /^\s*(\d+)\s+\S+\s+\S+\s+(.+?)\s*$/.exec(line);
      if (m && m[2] !== 'Name' && !m[2].startsWith('---')) theirs.set(m[2], Number(m[1]));
    }

    expect(theirs.size).toBeGreaterThan(0);
    expect(mine).toHaveLength(theirs.size);
    for (const e of mine) {
      expect(theirs.has(e.name)).toBe(true);
      expect(e.data.length).toBe(theirs.get(e.name));
    }
  });

  it('extracts bytes identical to unzip -p for every non-directory entry', () => {
    const mine = readZip(readFileSync(ZIP!)).filter((e) => !e.isDirectory);
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    for (const e of mine) {
      const real = execFileSync('unzip', ['-p', ZIP!, e.name], { maxBuffer: 256 * 1024 * 1024 });
      expect(sha(e.data)).toBe(sha(Buffer.from(real)));
    }
  });
});
