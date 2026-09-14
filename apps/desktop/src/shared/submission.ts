/** Tip submission state as it crosses IPC, and the disclosure copy.
 *
 *  TIP_SENDS and TIP_NEVER_SENT are a copy-by-value of apps/loadkit-site/lib/privacy-copy.ts;
 *  this package cannot import from the site, so they are pinned equal in submission.test.ts.
 *  Changing what a tip carries means changing the context builder, the catalog's
 *  parseSubmission, this file and privacy-copy.ts together.
 *
 *  No node or Electron imports: src/shared. */

/** Hand-copied from the catalog's own SUBMISSION_KINDS
 *  (apps/loadkit-catalog/lib/submission-handlers.ts) because this package cannot import from it,
 *  and PINNED to that file's source text in submission.test.ts - the same idiom this file's
 *  TIP_SENDS / TIP_NEVER_SENT already use against the site. Without the pin, a kind renamed in
 *  the catalog leaves this panel offering a value the server refuses, and nothing anywhere fails:
 *  the user picks it, writes a tip, and gets a 400. Keep it a flat list of quoted literals or the
 *  pin's regex stops matching. */
export const SUBMISSION_KINDS = ['game-fix', 'game-broken', 'app-request', 'product-feedback', 'guide-broken'] as const;
export type SubmissionKind = (typeof SUBMISSION_KINDS)[number];

export const KIND_LABELS: Record<SubmissionKind, string> = {
  'game-fix': 'A fix or tweak that worked',
  'game-broken': 'This game is broken, I have no fix',
  'app-request': 'An app Loadkit should list',
  'product-feedback': 'Feedback about Loadkit itself',
  // Sent by the Guides reader's report button, not offered in the tip panel's picker — see
  // TIP_PANEL_KINDS below. A guide report always names its guide, which a free-form tip cannot.
  'guide-broken': 'A guide no longer works',
};

/** The kinds a person can choose from in the tip panel. `guide-broken` is deliberately NOT here:
 *  it is raised from a specific guide, with that guide's slug attached, and a picker entry would
 *  invite it with no guide to point at. */
export const TIP_PANEL_KINDS = SUBMISSION_KINDS.filter((k) => k !== 'guide-broken');

/** Exactly the coarse fields the heartbeat already sends, plus which launcher the game came
 *  from. NO PATHS. The catalog refuses an unknown key here rather than dropping it. */
export interface TipContext {
  appVersion: string;
  platform: 'linux' | 'darwin' | 'win32';
  deviceClass: string;
  launcher: string;
  presentation: 'big-picture' | 'desktop';
}

export interface TipDraft {
  kind: SubmissionKind;
  body: string;
  gameName: string | null;
  gameSlug: string | null;
  links: string[];
  contact: string | null;
}

export type TipResult = { ok: true } | { ok: false; error: string };

export const TIP_PANEL_TITLE = 'Know a fix?';
export const TIP_HANDOFF_BODY =
  'Scan this with your phone to finish writing it there. The game and your setup are already filled in.';

export const TIP_SENDS = [
  'what you wrote',
  'the game you named, if you named one',
  'any links you added',
  'your email address, only if you chose to fill it in',
  'which app version, platform, device type, game launcher and window mode you are on, if the tip came from the Loadkit app',
] as const;

/** 'your IP address' is here for the same reason it is in the heartbeat's own NEVER_SENT, and its
 *  absence was a worse look than the truth: the tip endpoint READS the caller's IP (it is the
 *  rate-limiter key) and stores none of it, exactly like the telemetry endpoint. Promising it for
 *  one and staying quiet about the other reads as if the quiet one had something to hide.
 *  Pinned by value to the site's privacy-copy.ts, so both files change together. */
export const TIP_NEVER_SENT = ['your library', 'your account', 'file paths', 'hardware ids', 'your IP address'] as const;

/** The launchers a tip can name, and the CLOSED set main validates the renderer's argument
 *  against before it reaches a TipContext. These are exactly `InstalledGame.store`'s four values
 *  (shared/types.ts) - the scanner that found the game is the only thing that knows which
 *  launcher it came from, and it is locally produced, never wire data. All four satisfy the
 *  catalog's SLUG_RE, so no catalog change is needed to accept them. */
export const LAUNCHERS = ['steam', 'epic', 'gog', 'battlenet', 'manual'] as const;
export type Launcher = (typeof LAUNCHERS)[number];

/** The ONE shape of window.loadkit.submission - preload/index.ts implements it and
 *  renderer/window.d.ts declares it, both by reference, so a rename is a single type error
 *  rather than a silent drift that only surfaces as a runtime `undefined is not a function`.
 *  Same reasoning bench-types.ts's BenchmarkApi already documents.
 *
 *  Both methods take the launcher because the CONTEXT IS PER-GAME: the tip is about one game,
 *  and `send` re-resolves the context in main rather than trusting the renderer's snapshot, so
 *  passing it only to `context()` would discard it on the send that actually leaves the machine.
 *  `null` means the caller has no launcher to name; main falls back to 'unknown'. */
export interface SubmissionApi {
  context(launcher: string | null): Promise<TipContext | null>;
  send(draft: TipDraft, launcher: string | null): Promise<TipResult>;
}

/** Client-side caps, pinned by value to the catalog's parseSubmission (MAX_TEXT_CHARS,
 *  MAX_LINKS in apps/loadkit-catalog/lib/submission-handlers.ts). The server refuses the WHOLE
 *  submission when either is exceeded, so a form that does not cap them hands the user a
 *  permanent dead end on an input they had no way to know was wrong. */
export const MAX_TIP_BODY_CHARS = 4000;
export const MAX_TIP_LINKS = 3;
/** The catalog's NAME_RE limit. A game name this long is a scanner artefact, not something
 *  anyone typed, so it is truncated at every point that can produce one (the direct-send draft
 *  AND tip-url.ts's handoff `title`) rather than being allowed to refuse the whole tip over a
 *  field the user never touched. */
export const MAX_TIP_GAME_NAME_CHARS = 120;
