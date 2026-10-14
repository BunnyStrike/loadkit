import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// The brand is "Loadkit" in every user-facing string; "LOADKIT" only as the wordmark.
// Comments may say anything, so comment lines are skipped.
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

describe('brand copy', () => {
  it('never spells the brand "LoadKit" outside comments', () => {
    const root = join(__dirname);
    const offenders: string[] = [];
    // Main writes user-facing strings too: dialogs, notifications, tray, error messages.
    for (const file of [...sources(root), ...sources(join(root, '../shared')), ...sources(join(root, '../main'))]) {
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        const code = line.trim();
        if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return;
        const withoutTrailingComment = code.replace(/\s\/\/.*$/, '');
        if (withoutTrailingComment.includes('LoadKit')) offenders.push(`${file}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
