import type { BenchmarkTarget } from '../../shared/bench-types';
import type { OSPlatform, DeviceClassSlug } from '../../shared/types';

// rigbench ships linux/amd64, linux/arm64 and windows/amd64 builds — no darwin build exists and
// none is planned (see runner.ts's toRunnerPlatform / bench-types.ts's RunnerPlatform, which is
// the same 'linux' | 'windows' set for the same reason). Kept as its own local constant rather
// than importing RunnerPlatform's value space: that type describes the *download feed's* shape,
// this describes what preflight gates on, and the two happen to agree because they describe the
// same underlying fact, not because one derives from the other.
const SUPPORTED_OS = new Set<OSPlatform>(['linux', 'windows']);

/** Everything preflight needs to decide whether a benchmark may run, entirely pre-computed by
 *  the caller — preflight itself performs no I/O. `os`/`deviceClass` mirror PlatformInfo's own
 *  fields one-for-one (see platform.ts) so a caller building this from getPlatformInfo() is a
 *  field copy, not a re-derivation; `session` is PlatformInfo.isGameMode translated to the same
 *  'game' | 'desktop' vocabulary BenchmarkTarget.requiresSession already uses. `installedBuildId`
 *  comes from steam-build.ts's readInstalledBuildId — null means unknown (unreadable/absent/
 *  unparseable manifest), never "no build installed" vs "couldn't tell", because from here those
 *  are indistinguishable and must be treated identically (fail closed). `runnerAvailable` and
 *  `doctorOk` come from ensureRunner (runner.ts) and rigbench's own `doctor --json` respectively;
 *  both default to available/ok (`undefined` reads as `true`) so ctx objects that don't care
 *  about those two checks — e.g. every table-test in preflight.test.ts below — don't have to
 *  restate them. */
export interface PreflightContext {
  os: OSPlatform;
  deviceClass: DeviceClassSlug;
  session: 'game' | 'desktop';
  installedBuildId: string | null;
  runnerAvailable?: boolean;
  doctorOk?: boolean;
}

export type PreflightReason =
  // The served target's own shape is unusable — see the guard at the top of preflight() below
  // (final review, Important 4). Mirrored in bench-types.ts's BenchmarkRefusalReason, which this
  // file is the definitive source for.
  | 'target-invalid'
  | 'unsupported-os'
  | 'device-class'
  | 'session-mode'
  | 'build-mismatch'
  | 'build-unknown'
  | 'runner-unavailable'
  | 'doctor-failed';

// A reason code, not a boolean: the UI (a later task) renders one actionable sentence per reason
// ("switch to Desktop Mode", not a stack trace), which a boolean would have no way to carry.
// `unverified` on the ok:true branch is what lets a `warn`-policy target run on an unverified
// build while still telling the UI it should say so, rather than presenting the result exactly
// like a build-confirmed run.
export type PreflightResult =
  | { ok: true; unverified: boolean }
  | { ok: false; reason: PreflightReason; detail: string };

/** Decide whether `target` may run given `ctx`. Pure: no filesystem, network, or process access —
 *  every fact it needs already arrived on `ctx`, which is what makes the OS × device class ×
 *  session × build matrix exhaustively table-testable without mocking Electron, Steam, or
 *  rigbench itself. Checks run cheapest/most-local first and return on the first failure: OS,
 *  then device class, then session mode, then installed build, then the two checks that required
 *  actual I/O upstream (runner download, `doctor --json`). */
export function preflight(target: BenchmarkTarget, ctx: PreflightContext): PreflightResult {
  // Cheapest check of all, and the only one that defends the FUNCTION rather than the run (final
  // review, Important 4). `target` is typed as a BenchmarkTarget but arrives from targets.ts, which
  // reads an HTTP feed — every element is now validated at that boundary, but this function is the
  // one that would CRASH on a bad one (`target.appliesTo.includes(...)` throws a TypeError on a
  // missing/non-array value), and it crashed straight out of an IPC handler, so the user saw a
  // generic "Something went wrong" instead of a refusal they could act on. Failing closed here
  // means a malformed recipe can only ever cost a benchmark, never the call.
  const shape = target as unknown as { appliesTo?: unknown } | null | undefined;
  if (!shape || typeof shape !== 'object' || !Array.isArray(shape.appliesTo)) {
    return {
      ok: false,
      reason: 'target-invalid',
      detail: 'this benchmark recipe is malformed and cannot be run — refusing rather than guessing',
    };
  }

  if (!SUPPORTED_OS.has(ctx.os)) {
    return { ok: false, reason: 'unsupported-os', detail: `rigbench has no build for ${ctx.os}` };
  }

  if (!target.appliesTo.includes(ctx.deviceClass)) {
    return {
      ok: false,
      reason: 'device-class',
      detail: `this recipe was verified on ${target.appliesTo.join(', ') || 'no device classes'}, not ${ctx.deviceClass}`,
    };
  }

  if (target.requiresSession !== 'any' && target.requiresSession !== ctx.session) {
    const modeLabel = target.requiresSession === 'game' ? 'Game Mode' : 'Desktop Mode';
    return { ok: false, reason: 'session-mode', detail: `switch to ${modeLabel} to run this benchmark` };
  }

  // An unreadable/absent/unparseable manifest and a genuinely different build are both surfaced
  // through `unverified` when the target's policy is `warn` — the target says "run it anyway,
  // just tell the user it isn't confirmed", not "only warn about the specifically-unknown case".
  // A `refuse` target fails closed on either, with a distinct reason code so the UI can tell
  // "we don't know" (build-unknown) from "we know, and it's wrong" (build-mismatch).
  let unverified = false;
  if (target.verifiedBuildId) {
    const known = ctx.installedBuildId !== null;
    const matches = known && ctx.installedBuildId === target.verifiedBuildId;
    if (!matches) {
      if (target.buildMismatchPolicy === 'refuse') {
        return known
          ? {
              ok: false,
              reason: 'build-mismatch',
              detail: `installed build ${ctx.installedBuildId} does not match the verified build ${target.verifiedBuildId}`,
            }
          : {
              ok: false,
              reason: 'build-unknown',
              detail: 'could not read the installed game build; refusing to run an unverified recipe',
            };
      }
      unverified = true;
    }
  }

  if (ctx.runnerAvailable === false) {
    return { ok: false, reason: 'runner-unavailable', detail: 'the rigbench runner could not be downloaded or verified' };
  }

  if (ctx.doctorOk === false) {
    return { ok: false, reason: 'doctor-failed', detail: 'rigbench doctor reported a failing check on this machine' };
  }

  return { ok: true, unverified };
}
