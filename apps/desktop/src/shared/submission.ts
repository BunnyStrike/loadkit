/** Tip submission state as it crosses IPC, and the disclosure copy.
 *
 *  TIP_SENDS and TIP_NEVER_SENT are a copy-by-value of apps/loadkit-site/lib/privacy-copy.ts;
 *  this package cannot import from the site, so they are pinned equal in submission.test.ts.
 *  Changing what a tip carries means changing the context builder, the catalog's
 *  parseSubmission, this file and privacy-copy.ts together.
 *
 *  No node or Electron imports: src/shared. */

export const SUBMISSION_KINDS = ['game-fix', 'game-broken', 'app-request', 'product-feedback'] as const;
export type SubmissionKind = (typeof SUBMISSION_KINDS)[number];

export const KIND_LABELS: Record<SubmissionKind, string> = {
  'game-fix': 'A fix or tweak that worked',
  'game-broken': 'This game is broken, I have no fix',
  'app-request': 'An app Loadkit should list',
  'product-feedback': 'Feedback about Loadkit itself',
};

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

export const TIP_NEVER_SENT = ['your library', 'your account', 'file paths', 'hardware ids'] as const;
