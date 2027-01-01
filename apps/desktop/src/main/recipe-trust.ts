import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { findExtraV4, type ExtraV4 } from '@rig/catalog/protocol-v4';
import { TRUST_EXTRA_V4, verifyTrustStatement, type SignedRecipeLevel, type TrustAnchors, type TrustStatement } from '@rig/catalog/protocol-trust';

/** The release being replaced and the one arriving: a refresh that fails halfway still has the levels of what is saved. */
const KEPT = 2;
/** What is on disk: the statements in use, and the newest revision ever accepted for each release. */
interface Saved { statements: TrustStatement[]; newest: Map<string, number> }
const NO_LEVELS: ReadonlyMap<string, SignedRecipeLevel> = new Map();

/**
 * Keeps the signed recipe levels (`trust@1`) for the catalog releases this device holds, so they are there offline.
 * Every statement is checked again when it is read from disk. Trouble of any kind means "no levels": recipes are
 * then still shown and applied by hand, and never apply by themselves.
 *
 * `newest` outlives the statements: replaying genuine statements for other releases can push a statement out, but an
 * older one for the same release (with a level that was since taken away) is still refused.
 */
export function createRecipeTrust(deps: { path: string; anchors: TrustAnchors; warn?: (message: string) => void }) {
  const warn = deps.warn ?? ((message: string) => console.warn(`[loadkit] ${message}`));
  const reason = (error: unknown) => (error instanceof Error ? error.message : 'unknown reason');
  let held: Saved | null = null;
  let tail: Promise<unknown> = Promise.resolve();

  async function load(): Promise<Saved> {
    if (held) return held;
    let saved: { statements?: unknown; newest?: unknown } | null = null;
    try { saved = JSON.parse(readFileSync(deps.path, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') warn(`Saved recipe levels could not be read: ${reason(error)}`); }
    const newest = new Map<string, number>();
    for (const [approval, revision] of Object.entries(saved?.newest ?? {})) if (Number.isSafeInteger(revision)) newest.set(approval, revision as number);
    const statements: TrustStatement[] = [];
    for (const item of Array.isArray(saved?.statements) ? saved.statements.slice(0, KEPT) : []) {
      try {
        const statement = await verifyTrustStatement(item, deps.anchors);
        const { coreApprovalSha256, revision } = statement.payload;
        if (revision < (newest.get(coreApprovalSha256) ?? 0)) throw new Error('they are older than the newest seen');
        newest.set(coreApprovalSha256, revision);
        statements.push(statement);
      } catch (error) { warn(`Saved recipe levels were refused: ${reason(error)}`); }
    }
    return (held = { statements, newest });
  }
  async function save({ statements, newest }: Saved) {
    const temp = `${deps.path}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(deps.path), { recursive: true });
      await writeFile(temp, JSON.stringify({ statements, newest: Object.fromEntries(newest) }), { mode: 0o600, flush: true });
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
    const { statements, newest } = await load();
    const { coreApprovalSha256: approval, revision } = next.payload;
    if (revision < (newest.get(approval) ?? 0)) throw new Error('they are older than the saved ones');
    const same = statements.find((s) => s.payload.coreApprovalSha256 === approval);
    if (same?.payload.revision === revision) return;
    held = { statements: [next, ...statements.filter((s) => s !== same)].slice(0, KEPT), newest: new Map(newest).set(approval, revision) };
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
      const statement = (await load()).statements.find((s) => s.payload.coreApprovalSha256 === approvalSha256);
      return statement ? new Map(statement.payload.recipes.map((r) => [r.id, r.level])) : NO_LEVELS;
    },
  };
}
