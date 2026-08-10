import type { InstallResult } from '../../shared/types';
import type { RunResult } from './types';

/** Is this the "the binary isn't on this machine" failure?
 *
 *  Reads the ERROR OBJECT, not a thrown exception. `child_process.spawnSync` does **not**
 *  throw on ENOENT — verified directly on this machine (2026-08-09, Node 22, macOS):
 *  `spawnSync('definitely-not-a-real-binary-xyz', ['--v'])` returned
 *  `threw: false, status: null, error.code: 'ENOENT'`. Every `try/catch` written around a
 *  spawnSync-backed `run` is therefore dead code, and the named "package manager is missing"
 *  message it guarded could never fire — which is exactly the default state of a fresh Mac
 *  (no Homebrew) and of a stripped Windows build (no winget). */
export function isMissingBinaryError(err: unknown): boolean {
  if (!err) return false;
  return (err as NodeJS.ErrnoException).code === 'ENOENT' || /\bENOENT\b/.test(String(err));
}

export function isMissingBinary(r: RunResult): boolean {
  return isMissingBinaryError(r.error);
}

/** The child's own stderr as text, '' when there is none. spawnSync hands back a Buffer;
 *  an injected fake may hand back a string; a spawn that never started has neither. */
export function stderrText(r: RunResult): string {
  if (r.stderr === undefined || r.stderr === null) return '';
  return r.stderr.toString().trim();
}

/** The error text for a command that ran but did not succeed. Spec §5: "Install fails → the
 *  runner's own stderr, surfaced — never swallowed." An exit code alone tells a player
 *  nothing; `winget install exited 1` is not a reason.
 *
 *  `status === null` with no ENOENT means the child never produced an exit code at all
 *  (killed by a signal, spawn refused for another reason). That is a FAILURE, and it must not
 *  be reported as the ordinary "exited <n>" case with the word `null` in it. */
export function runFailureMessage(label: string, r: RunResult): string {
  const base = r.status === null
    ? `${label} did not run to completion${r.error ? `: ${r.error.message}` : ''}`
    : `${label} exited ${r.status}`;
  const stderr = stderrText(r);
  return stderr ? `${base}: ${stderr}` : base;
}

/** One package-manager verb (install/uninstall/update).
 *
 *  Returns the named missing-package-manager message as an `InstallResult` rather than
 *  throwing it: the Detail screen renders `result.error` verbatim but funnels a THROW through
 *  `friendlyErrorNote`, which is generic by design — so a thrown named message would reach the
 *  player as "Something went wrong. Please try again.", the exact outcome the spec's §5 table
 *  rules out. */
export function runVerb(label: string, missingMessage: string, run: () => RunResult): InstallResult {
  const r = run();
  if (isMissingBinary(r)) return { ok: false, error: missingMessage };
  if (r.status === 0) return { ok: true };
  return { ok: false, error: runFailureMessage(label, r) };
}

/** A package-manager "is this installed?" probe.
 *
 *  Unlike the verbs above this THROWS on a missing package manager, because its return type is
 *  a boolean and `false` here would be a claim ("this app is not installed") made on the basis
 *  of a command that never ran. A no-exit-status result (`status === null`) is treated the same
 *  way for the same reason — a silent `false` is the failure mode this whole fix exists to
 *  remove. Callers that only want a best-effort answer already catch (see Detail.tsx). */
export function probeInstalled(label: string, missingMessage: string, run: () => RunResult): boolean {
  const r = run();
  if (isMissingBinary(r)) throw new Error(missingMessage);
  if (r.status === null) throw new Error(runFailureMessage(label, r));
  return r.status === 0;
}
