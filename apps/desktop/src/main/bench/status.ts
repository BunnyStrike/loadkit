import type { BenchmarkOutcome, SealedBundle, StatusEvent, StatusSnapshot } from '../../shared/bench-types';

export type { StatusEvent, StatusSnapshot, BenchmarkOutcome, SealedBundle };

// This module owns rigbench's `--status-file` contract end to end: parsing the file it writes
// (readStatusFile) and turning a parsed snapshot into the four-way outcome the rest of Loadkit
// acts on (deriveOutcome). Neither function does any polling or waiting — see run.ts for why: the
// whole point of this design is that Loadkit's renderer is destroyed and NOTHING observes the file
// while a run is in flight. This module is only ever called once, after the child process that
// rigbench ran as has already exited (run.ts), or at app start to check for a stale run (reattach).
//
// Status-file semantics (rigbench warns once and runs UNOBSERVED if --status-file is unwritable —
// see internal/gamerun/status.go — so "file absent" must never be read as "run failed"):
//   - absent (readFile throws)                          -> readStatusFile returns null -> unknown
//   - present but not valid JSON                         -> readStatusFile returns null -> unknown
//   - present, valid JSON, but not shaped like a Status   -> readStatusFile returns null -> unknown
//     (missing/mistyped `terminal`/`ok` in particular: those are exactly the two fields the rest of
//     this file keys off, so a value we can't confidently read as a boolean must never be silently
//     coerced into one — coercing `undefined` to `false` would misreport a malformed file as a
//     definite "did not finish" rather than "we don't actually know".)
//   - present, terminal:false                            -> deriveOutcome returns 'abandoned'
//   - present, terminal:true, ok:false                    -> deriveOutcome returns 'failed'
//   - present, terminal:true, ok:true                     -> deriveOutcome returns 'success'
//
// Never `tail -f` this file: rigbench writes temp+rename, which replaces the inode, so a follower
// silently watches the old, now-unlinked file forever. `readFile` must be a plain whole-file read
// (e.g. fs.readFileSync), never a stream left open across writes.

function asString(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function toStatusEvent(v: unknown): StatusEvent | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const at = asString(r.at);
  const kind = asString(r.kind);
  if (at === null || kind === null) return null;
  const detail = typeof r.detail === 'string' ? r.detail : undefined;
  return { at, kind, detail };
}

/** Validate a parsed JSON value against the Status shape, or fail closed to null. Mirrors
 *  runner.ts's toValidatedArtifact: fail-per-element within `events` (a single garbled transition
 *  doesn't take out the whole snapshot) but fail-closed on the document's own load-bearing fields
 *  (`terminal`, `ok`) — those two decide which of the four outcomes this run gets, so an
 *  untrustworthy read of either must produce "no snapshot at all" (-> unknown upstream), never a
 *  guessed default. */
function toStatusSnapshot(v: unknown): StatusSnapshot | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const runId = asString(r.run_id);
  const phase = asString(r.phase);
  if (runId === null || phase === null) return null;
  if (typeof r.terminal !== 'boolean' || typeof r.ok !== 'boolean') return null;
  const error = typeof r.error === 'string' ? r.error : undefined;
  const events = Array.isArray(r.events)
    ? r.events.map(toStatusEvent).filter((e): e is StatusEvent => e !== null)
    : [];
  return { runId, phase, terminal: r.terminal, ok: r.ok, error, events };
}

export interface ReadStatusDeps {
  // A whole-file synchronous read (e.g. `(p) => fs.readFileSync(p, 'utf8')`), NOT a stream and NOT
  // a tail — see the module header comment. Expected to throw when the path doesn't exist; that
  // throw is what tells readStatusFile the run is unobserved rather than something to report on.
  readFile: (path: string) => string;
}

/** Read and parse rigbench's status file, once. Returns null for "absent", "unreadable",
 *  "unparseable JSON", and "valid JSON but not shaped like a Status" alike — deriveOutcome turns
 *  every one of those into 'unknown', never a guessed result. Never throws. */
export function readStatusFile(path: string, deps: ReadStatusDeps): StatusSnapshot | null {
  let raw: string;
  try {
    raw = deps.readFile(path);
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return toStatusSnapshot(parsed);
}

/** Pair up rigbench's `pass_imported` (bundle RunID) / `bundle_sealed` (bundle sha256) event pairs
 *  — see cmd/rigbench/gamerun_cmd.go's emitBundleEvents, which always emits them adjacently, in
 *  that order, once per sealed pass. A multi-pass ladder run seals several bundles; this returns
 *  all of them, in order, so a caller can tell a single local pass from a real ladder (the "one
 *  pass is not three" honesty rule — Task 7). Any `pass_imported` that isn't immediately followed
 *  by a `bundle_sealed` with real detail strings (a truncated/reordered events array — should not
 *  happen given temp+rename, but readStatusFile's validator does not itself guarantee event
 *  ordering) is skipped rather than guessed at: a bundle Loadkit cannot both name and hash is not
 *  reported as evidence. */
function extractBundles(events: StatusEvent[]): SealedBundle[] {
  const bundles: SealedBundle[] = [];
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const next = events[i + 1];
    if (ev.kind === 'pass_imported' && next?.kind === 'bundle_sealed' && ev.detail && next.detail) {
      bundles.push({ runId: ev.detail, bundleHash: next.detail });
    }
  }
  return bundles;
}

/** The status-file semantics, as a pure mapping — see the module header comment for the full
 *  table. `snapshot` is exactly what readStatusFile returns, including null for "no snapshot at
 *  all" (absent/unreadable/unparseable/malformed), which all collapse to the same 'unknown'
 *  outcome: from here, none of those cases are distinguishable from each other, and none of them
 *  may ever be read as a result. */
export function deriveOutcome(snapshot: StatusSnapshot | null): BenchmarkOutcome {
  if (!snapshot) return { kind: 'unknown' };
  if (!snapshot.terminal) return { kind: 'abandoned' };
  if (!snapshot.ok) {
    return { kind: 'failed', error: snapshot.error ?? 'rigbench reported a failed run', events: snapshot.events };
  }
  return { kind: 'success', runId: snapshot.runId, bundles: extractBundles(snapshot.events), events: snapshot.events };
}
