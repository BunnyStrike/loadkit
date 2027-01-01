/** Who stands behind a recipe, and the words for it. No node or Electron imports: src/shared. */
export const RECIPE_TRUST_LEVELS = ['official', 'verified', 'unverified'] as const;
export type RecipeTrust = (typeof RECIPE_TRUST_LEVELS)[number];

/** Starts the id of every unverified recipe, so it never mixes with a signed recipe of the same name. */
export const DRAFT_PREFIX = 'draft:';

export const TRUST_LABELS: Record<RecipeTrust, { label: string; about: string }> = {
  official: { label: 'Official', about: 'Written and signed by Loadkit.' },
  verified: { label: 'Verified', about: 'Written by a tester, then checked, tried on real hardware and signed by Loadkit.' },
  unverified: { label: 'Unverified', about: 'A file on this device that Loadkit has not checked or signed. It can change or break the game. It only applies when you press Apply.' },
};
/** A signed recipe whose level this device does not know: from a catalog without levels, or not fetched yet. */
export const NO_TRUST_LABEL = { label: 'Level unknown', about: 'Signed by Loadkit. Its trust level is not known on this device yet, so it only applies when you press Apply.' };
/** Development only: the old unsigned feed, which has no levels and carries no signature. */
export const UNSIGNED_LABEL = { label: 'Unsigned catalog', about: 'From an unsigned development catalog.' };

export type RecipeDraftSendError = 'missing' | 'no-invite' | 'invite-refused' | 'closed' | 'already-sent' | 'rate-limited' | 'refused' | 'network';
export type RecipeDraftSendResult = { ok: true } | { ok: false; error: RecipeDraftSendError };
export const DRAFT_SEND_ERRORS: Record<RecipeDraftSendError, string> = {
  missing: 'This recipe file is no longer there.',
  'no-invite': 'Sending needs an invite. Put your invite code in invite.txt, in the recipe-drafts folder.',
  'invite-refused': 'This invite code is not active.',
  closed: 'Loadkit is not taking recipes from testers yet.',
  'already-sent': 'This exact recipe was already sent.',
  'rate-limited': 'Too many recipes sent. Try again in an hour.',
  refused: 'The recipe was not accepted. Run check-recipes on the file to see what is wrong.',
  network: 'Could not reach Loadkit. Check the connection and try again.',
};
