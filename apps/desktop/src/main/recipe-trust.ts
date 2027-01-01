import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { findExtraV4, type ExtraV4 } from '@rig/catalog/protocol-v4';
import { TRUST_EXTRA_V4, verifyTrustStatement, type SignedRecipeLevel, type TrustAnchors, type TrustStatement } from '@rig/catalog/protocol-trust';

/** The release being replaced and the one arriving: a refresh that fails halfway still has the levels of what is saved. */
const KEPT = 2;
const NO_LEVELS: ReadonlyMap<string, SignedRecipeLevel> = new Map();

/**
 * Keeps the signed recipe levels (`trust@1`) for the catalog releases this device holds, so they are there offline.
 * Every statement is checked again when it is read from disk. Trouble of any kind means "no levels": recipes are
 * then still shown and applied by hand, and never apply by themselves.
 */
export function createRecipeTrust(deps: { path: string; anchors: TrustAnchors; warn?: (message: string) => void }) {
  const warn = deps.warn ?? ((message: string) => console.warn(`[loadkit] ${message}`));
  const reason = (error: unknown) => (error instanceof Error ? error.message : 'unknown reason');
  let held: TrustStatement[] | null = null;
  let tail: Promise<unknown> = Promise.resolve();

  async function load(): Promise<TrustStatement[]> {
    if (held) return held;
    let saved: unknown = [];
    try { saved = JSON.parse(readFileSync(deps.path, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') warn(`Saved recipe levels could not be read: ${reason(error)}`); }
    const valid: TrustStatement[] = [];
    for (const item of Array.isArray(saved) ? saved.slice(0, KEPT) : []) {
      try { valid.push(await verifyTrustStatement(item, deps.anchors)); }
      catch (error) { warn(`Saved recipe levels were refused: ${reason(error)}`); }
    }
    return (held = valid);
  }
  async function save(statements: TrustStatement[]) {
    const temp = `${deps.path}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(deps.path), { recursive: true });
      await writeFile(temp, JSON.stringify(statements), { mode: 0o600, flush: true });
      await rename(temp, deps.path);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      warn(`Recipe levels could not be saved: ${reason(error)}`); // still used until the app closes
    }
  }
  async function take(extras: readonly ExtraV4[]) {
    const offered = findExtraV4(extras, TRUST_EXTRA_V4);
    if (!offered) return; // protocol 3 fallback, or no levels signed yet: what is saved stays right for its release
    const next = await verifyTrustStatement(offered, deps.anchors);
    const current = await load();
    const same = current.find((s) => s.payload.coreApprovalSha256 === next.payload.coreApprovalSha256);
    if (same && same.payload.revision >= next.payload.revision) {
      if (same.payload.revision > next.payload.revision) throw new Error('they are older than the saved ones');
      return;
    }
    held = [next, ...current.filter((s) => s !== same)].slice(0, KEPT);
    await save(held);
  }
  return {
    /** Takes the levels out of the catalog's extras. Never throws. */
    accept(extras: readonly ExtraV4[]): void {
      tail = tail.then(() => take(extras)).catch((error) => warn(`Recipe levels in the catalog were refused: ${reason(error)}`));
    },
    /** Recipe UUID to level, for exactly this catalog release. Waits for a statement that is still being checked. */
    async levels(approvalSha256: string): Promise<ReadonlyMap<string, SignedRecipeLevel>> {
      await tail;
      const statement = (await load()).find((s) => s.payload.coreApprovalSha256 === approvalSha256);
      return statement ? new Map(statement.payload.recipes.map((r) => [r.id, r.level])) : NO_LEVELS;
    },
  };
}
