/** How visible a feature is. `internal` is deliberately NOT reachable by opting into beta -
 *  see main/flags/resolve.ts. */
export type FlagStage = 'stable' | 'beta' | 'internal';

/** One feature flag. `summary` is shown to beta users in Settings, so write it for them, not
 *  for us.
 *
 *  This file lives in src/shared, not src/main, because BOTH programs need it: main resolves
 *  the stages, and Settings lists the beta-stage summaries. The renderer's tsconfig includes
 *  only src/renderer and src/shared, so a registry under src/main would not compile there. It
 *  has no node or Electron imports, which is what makes shared its correct home. */
export type FlagSpec = { name: string; stage: FlagStage; summary: string };

/** The declaration, and the only thing that changes when a feature graduates.
 *
 *  `as const satisfies` is load-bearing twice over: `as const` narrows `name` to string literals
 *  so `FlagName` is a union (a typo in useFlag is then a COMPILE error, not a silent false), and
 *  `satisfies` still type-checks each entry against FlagSpec, which a bare `as const` would not. */
export const FLAGS = [
  {
    name: 'minecraftTiles',
    stage: 'internal',
    summary: 'Pin a Prism instance or world as its own Steam shortcut.',
  },
] as const satisfies readonly FlagSpec[];

export type FlagName = (typeof FLAGS)[number]['name'];

/** Resolved flags as they cross IPC. A plain record rather than Record<FlagName, boolean> because
 *  it is serialized wire data; the renderer's useFlag() re-narrows on read. */
export type FlagMap = Record<string, boolean>;

/** What `loadkit:flags:get` answers with. The opt-in travels ALONGSIDE the flags because it is
 *  not recoverable from them: with no beta-stage flag declared the resolved map says nothing
 *  about whether the user opted in, so a Settings switch fed only by FlagMap would render off
 *  for someone who is opted in - a state they were never in. */
export type FlagState = { flags: FlagMap; betaOptIn: boolean };

/** Result of persisting the opt-in. Declared ONCE, here, and imported by both the main-process
 *  handler and the renderer - a second copy would drift. */
export type SetBetaResult = { ok: true } | { ok: false; error: string };
