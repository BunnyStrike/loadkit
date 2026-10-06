import type { KVNode } from '../steam/keyvalues';

// The ladder rigbench runs, generated FOR THIS MACHINE at run time.
//
// WHY THIS FILE EXISTS AT ALL. `rigbench gamerun` refuses to start without `--ladder` for any
// non-fixed-route recipe (cmd/rigbench/gamerun_cmd.go: `--ladder is required`, exit 2, before
// anything launches). A ladder names the settings each pass runs under, and the only setting
// Layer 1 sweeps is `resolution` — one rung, the resolution this box actually renders at.
//
// THE HAZARD, which is the entire reason this is computed rather than shipped. rigbench's import
// gate compares the rung's resolution against what the GAME ITSELF recorded in its own result file
// and REFUSES TO SEAL when they disagree:
//
//     "alien-isolation pass 1 ran at 3840x2160 but the rung asked for 2560x1440 — the game's own
//      result file disagrees with the settings we wrote. Refusing to seal a bundle labelled
//      2560x1440."
//
// That refusal happens AFTER a full capture — minutes of the user's time and a game launch — and
// it is the correct behaviour (a 4K number labelled 1440p is worse than no number). It was
// observed on real hardware on 2026-08-05. So a catalog target CANNOT ship a fixed rung and expect
// it to hold: the rendered resolution is a property of the machine, not of the target.
//
// THREE VALUES DECIDE WHAT GETS RENDERED, and only two of them are visible to Loadkit:
//
//   | value                  | owner                        | how we read it                     |
//   |------------------------|------------------------------|------------------------------------|
//   | the ladder rung        | us, here                     | we emit it                         |
//   | `GameResolutionGlobal` | SteamOS game mode            | Steam's localconfig.vdf            |
//   | the display mode       | the user's hardware/compositor| Electron's screen.getPrimaryDisplay|
//
// `GameResolutionGlobal` CLAMPS EVERY GAME in game mode. On the Steam Machine, leaving it unset
// produced a ~75% render inset (the game rendered smaller than the display and was scaled up), and
// once set to 4K it made a 1440p-labelled ladder get refused. Neither state is one we can label a
// bundle from by guessing.
//
// THE RULE THIS FILE IMPLEMENTS: agree, or refuse. When every value we can see names the same
// resolution, that is the rung. When they disagree — or when game mode is active and
// `GameResolutionGlobal` is unset or holds something we cannot parse — we REFUSE TO RUN and say
// exactly which values conflict. A refusal costs the user a sentence; a guess costs them a full
// capture and either a rigbench refusal at the very end or, far worse, a mislabelled sealed
// bundle. Refusing early is the correct outcome, not a degraded one.
//
// Deliberately pure — no Electron, no fs. Every fact arrives as an argument, exactly like
// preflight.ts, which is what makes the whole matrix table-testable. main/index.ts does the
// reading (screen.getPrimaryDisplay, localconfig.vdf) and hands the values here.

/** A display mode in PHYSICAL pixels — what the game will actually render into, which is what the
 *  game's own result-file readback reports and therefore the only thing worth comparing against.
 *  Electron's `Display.size` is in DIPs, so main/index.ts multiplies by `scaleFactor` before
 *  calling in here. */
export interface DisplayMode {
  width: number;
  height: number;
}

/** The resolved rung, or a refusal carrying a sentence the UI renders verbatim (see the renderer's
 *  RefusedView, which prints `detail` directly rather than switching on a reason code).
 *  `detail` on the ok branch is a human-readable note about WHERE the value came from — logged, not
 *  used for any decision, so a run's rung can be explained after the fact without re-deriving it. */
export type LadderResolution =
  | { ok: true; resolution: string; detail: string }
  | { ok: false; error: string };

/** The Steam session Loadkit is running in, in the same vocabulary bench/service.ts's
 *  PlatformSnapshot already uses. `GameResolutionGlobal` is a GAME MODE setting: it clamps every
 *  game launched from the Steam UI under gamescope and has no effect on a desktop-session launch,
 *  so the two sessions genuinely need different rules here rather than one rule with an exception. */
export type SteamSession = 'game' | 'desktop';

function isPositiveInteger(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}

/** `WIDTHxHEIGHT` -> a DisplayMode, or null for anything else. Deliberately strict: only a literal
 *  `<digits>x<digits>` is accepted. rigbench's own comparison (capture.SameResolution) is lenient —
 *  it tiers by HEIGHT, so "1440p" and "2560x1440" agree — but leniency belongs on the READING side
 *  of a comparison, never on the side that MINTS the label. A rung we cannot state exactly is a
 *  rung we must not write. */
export function parseResolution(raw: unknown): DisplayMode | null {
  if (typeof raw !== 'string') return null;
  const m = /^\s*(\d{1,5})\s*[xX]\s*(\d{1,5})\s*$/.exec(raw);
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  if (!isPositiveInteger(width) || !isPositiveInteger(height)) return null;
  return { width, height };
}

export function formatResolution(mode: DisplayMode): string {
  return `${mode.width}x${mode.height}`;
}

// Subtrees of localconfig.vdf that hold PER-APP data (`...Steam` -> `apps` -> `<appid>` -> ...),
// never the user's own game-mode settings. Not descended into (fix round 1, Important 3): the
// recursive search below exists so a Valve reshuffle of the user-config sections cannot silently
// make the key unfindable, but that same breadth would pick up any same-named per-app key and
// report it as a SECOND value — which resolveRenderResolution would then explain to a single-user
// machine as "your Steam users disagree". A refusal with a wrong explanation is worse than the
// refusal itself, because the user cannot act on it.
const PER_APP_SUBTREE_KEYS = new Set(['apps']);

/** Canonical form of a `GameResolutionGlobal` value, for de-duplication ONLY.
 *
 *  Parseable values collapse to `WIDTHxHEIGHT` (fix round 1, Important 3): raw-string dedupe made
 *  `3840x2160` and `3840X2160` — the same mode, differently cased — read as two users disagreeing.
 *  Unparseable values keep their trimmed original so resolveRenderResolution can quote them back at
 *  the user verbatim; they are lower-cased only for the dedupe key, never in what is returned. */
function canonicalizeClamp(raw: string): { key: string; value: string } | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const parsed = parseResolution(trimmed);
  if (parsed) {
    const value = formatResolution(parsed);
    return { key: value, value };
  }
  return { key: trimmed.toLowerCase(), value: trimmed };
}

/** Every DISTINCT `GameResolutionGlobal` value in a parsed Steam KeyValues tree, in first-seen
 *  order, canonicalized by MODE rather than by raw string (see canonicalizeClamp).
 *
 *  Searched RECURSIVELY by key name rather than at a fixed path (`UserLocalConfigStore` ->
 *  ... -> `GameResolutionGlobal`): Valve has moved this key between localconfig.vdf sections across
 *  SteamOS releases, and a hardcoded path that silently misses it reads identically to "the user
 *  never set it" — which is precisely the state this module refuses on. Missing the key must not be
 *  something a schema change can cause quietly. The per-app subtree is excluded (see
 *  PER_APP_SUBTREE_KEYS), which is the one place breadth actively hurts.
 *
 *  Returns an ARRAY, not a single value, because a machine can have several Steam users and each
 *  carries its own localconfig.vdf. Two users that genuinely disagree is a real ambiguity about
 *  what the next game launch will be clamped to, and resolveRenderResolution refuses on it rather
 *  than picking one. Never throws: a malformed tree yields whatever was found.
 *
 *  Case-insensitive on the key: the on-disk casing is Valve's, not ours. */
export function findGameResolutionGlobal(node: unknown): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const walk = (n: unknown, depth: number): void => {
    // Bounded depth: `node` is parsed from a file on disk, and a pathological/hand-edited tree must
    // not turn a refusal check into a stack overflow. Real localconfig.vdf nesting is <10 deep.
    if (depth > 32 || !n || typeof n !== 'object') return;
    for (const [key, value] of Object.entries(n as KVNode)) {
      if (typeof value === 'string') {
        if (key.toLowerCase() === 'gameresolutionglobal') {
          const canonical = canonicalizeClamp(value);
          if (canonical && !seen.has(canonical.key)) {
            seen.add(canonical.key);
            found.push(canonical.value);
          }
        }
        continue;
      }
      if (PER_APP_SUBTREE_KEYS.has(key.toLowerCase())) continue;
      walk(value, depth + 1);
    }
  };
  try {
    walk(node, 0);
  } catch {
    // A hostile object with a throwing getter must degrade to "we found nothing", which
    // resolveRenderResolution treats as UNSET — a refusal in game mode, never a guess.
    return found;
  }
  return found;
}

export interface RenderResolutionInput {
  /** The primary display's mode in PHYSICAL pixels, or null when it could not be read at all. */
  display: DisplayMode | null;
  /** Every distinct `GameResolutionGlobal` found across this machine's Steam users (see
   *  findGameResolutionGlobal). Empty means the key is not set anywhere. */
  gameResolutionGlobal: string[];
  session: SteamSession;
}

/** Decide the single resolution this machine will actually render at, or refuse and say why.
 *
 *  Never throws and never guesses. Every refusal names the conflicting values verbatim, because the
 *  user's fix is always "make these two agree" and they cannot do that without being told which two.
 *
 *  Game mode is the strict case: `GameResolutionGlobal` must be SET and must AGREE with the display
 *  mode ("Native" agrees by definition: it IS the display mode). "Unset" is refused rather than treated as "native" specifically because unset is the state
 *  that produced the ~75% render inset on hardware — it does not mean "no clamp", it means "a clamp
 *  we cannot predict". Desktop mode ignores `GameResolutionGlobal` entirely (it is a game-mode
 *  setting) and uses the display mode alone. */
export function resolveRenderResolution(input: RenderResolutionInput): LadderResolution {
  const { display, session } = input;
  const values = Array.isArray(input.gameResolutionGlobal) ? input.gameResolutionGlobal : [];

  if (!display || !isPositiveInteger(display.width) || !isPositiveInteger(display.height)) {
    return {
      ok: false,
      error:
        'Loadkit could not read this display\'s resolution, so it cannot label a benchmark with the ' +
        'resolution the game will render at. Refusing to run rather than guess.',
    };
  }
  const displayText = formatResolution(display);

  if (session === 'desktop') {
    // GameResolutionGlobal is a game-mode clamp; a desktop-session launch is not subject to it, so
    // a value sitting in localconfig.vdf here is information, not a conflict.
    const note = values.length > 0
      ? ` (Steam's GameResolutionGlobal is ${values.join(' / ')}, which only applies in Game Mode and was ignored)`
      : '';
    return { ok: true, resolution: displayText, detail: `desktop session; display mode ${displayText}${note}` };
  }

  if (values.length === 0) {
    return {
      ok: false,
      error:
        `Steam Game Mode has no display resolution set (GameResolutionGlobal is unset), so it will clamp the game ` +
        `to a resolution Loadkit cannot predict — on a Steam Machine this rendered the game at roughly 75% of the ` +
        `display and scaled it up. This display is ${displayText}. Set Steam's Game Mode display resolution to ` +
        `${displayText}, or run the benchmark from Desktop Mode. Refusing to run rather than label a measurement ` +
        `with a resolution it may not have used.`,
    };
  }
  if (values.length > 1) {
    return {
      ok: false,
      error:
        `This machine's Steam users disagree about Game Mode's display resolution (GameResolutionGlobal is ` +
        `${values.join(' and ')}), so Loadkit cannot tell which one the next game launch will be clamped to. ` +
        `Make them agree — this display is ${displayText} — and try again.`,
    };
  }

  const raw = values[0];
  // "Native" is Steam's explicit "render at the display's own resolution" (the Display settings
  // dropdown's "Native (WxH)"), so it names the display mode we already read. That makes it
  // agreement rather than a guess, unlike unset, which clamps unpredictably (above). Seen on the
  // Steam Machine on 2026-09-23, where it refused a correctly configured 3440x1440 machine. If the
  // game still renders at something else, rigbench's import gate refuses to seal the bundle, so a
  // wrong reading here costs a run, never a mislabelled result.
  if (raw.trim().toLowerCase() === 'native') {
    return {
      ok: true,
      resolution: displayText,
      detail: `game session; GameResolutionGlobal is "${raw}" (the display's own resolution), display mode ${displayText}`,
    };
  }
  const clamp = parseResolution(raw);
  if (!clamp) {
    return {
      ok: false,
      error:
        `Steam Game Mode's display resolution (GameResolutionGlobal) is "${raw}", which Loadkit cannot read as a ` +
        `WIDTHxHEIGHT resolution, so it cannot tell what the game will actually render at. This display is ` +
        `${displayText}. Set Game Mode's resolution explicitly, or run the benchmark from Desktop Mode.`,
    };
  }
  const clampText = formatResolution(clamp);
  if (clampText !== displayText) {
    return {
      ok: false,
      error:
        `Steam Game Mode will clamp the game to ${clampText}, but this display is running at ${displayText}. ` +
        `Loadkit cannot tell which resolution the game's own result file will report, and rigbench refuses to seal ` +
        `a bundle whose label disagrees with it — after a full capture. Make the two match (set Game Mode's display ` +
        `resolution to ${displayText}, or change the display mode to ${clampText}) and try again.`,
    };
  }

  return {
    ok: true,
    resolution: displayText,
    detail: `game session; display mode and GameResolutionGlobal both ${displayText}`,
  };
}

// A recipe id is a rigbench game id (`alien-isolation`, `cyberpunk2077`) and reaches us from a
// blind-cast HTTP feed (targets.ts) — the same trust level main/index.ts's safeRecipeDir already
// applies its sanitize-then-contain discipline to. Here the value is not a path but a YAML SCALAR,
// so the failure mode is different and worse: an id containing a newline or a quote would let the
// feed inject arbitrary YAML into the ladder — extra rungs, a different `game:` — which rigbench
// would then execute. Refuse outright rather than escape: no legitimate recipe id needs anything
// outside this set.
const SAFE_RECIPE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_RESOLUTION = /^\d{1,5}x\d{1,5}$/;

/** The ladder file's contents: one game, one rung, the resolution this machine renders at.
 *
 * ```yaml
 * game: "alien-isolation"
 * rungs:
 *   - { resolution: "3840x2160" }
 * ```
 *
 *  Shape matches rigbench's `gamerun.Ladder` (internal/gamerun/executor.go) and the committed
 *  `plans/*.yaml` files exactly. `game` MUST equal the recipe id: rigbench compares them and exits 2
 *  on a mismatch (`ladder %s is for game %q, but --game is %q`).
 *
 *  THROWS on an unusable game id or resolution rather than emitting a best-effort file. This runs
 *  behind main/index.ts's prepareLadder, which turns a throw into a refusal the user can read; a
 *  silently-wrong ladder would instead be discovered by rigbench after a full capture, which is the
 *  exact failure this whole module exists to move earlier. */
export function buildLadderYaml(game: string, resolution: string): string {
  if (typeof game !== 'string' || !SAFE_RECIPE_ID.test(game)) {
    throw new Error(`invalid rigbench recipe id for a ladder: ${JSON.stringify(game)}`);
  }
  if (typeof resolution !== 'string' || !SAFE_RESOLUTION.test(resolution)) {
    throw new Error(`invalid ladder resolution: ${JSON.stringify(resolution)}`);
  }
  return [
    '# Generated by Loadkit for THIS machine — do not edit, it is rewritten before every run.',
    '# The rung must match what the box actually renders at, or rigbench refuses to seal the',
    '# bundle after the capture. See src/main/bench/ladder.ts.',
    `game: "${game}"`,
    'rungs:',
    `  - { resolution: "${resolution}" }`,
    '',
  ].join('\n');
}
