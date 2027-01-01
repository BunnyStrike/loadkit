import { useState } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { RecipeEntry } from '@shared/types';
import { DRAFT_SEND_ERRORS, NO_TRUST_LABEL, TRUST_LABELS, UNSIGNED_LABEL, type RecipeDraftSendResult } from '@shared/recipe-trust';
import { StatusChip, type StatusTone } from '@novalite/rig-ui';
import { useFocusScroll } from '../lib/useFocusScroll';

type Trusted = Pick<RecipeEntry, 'trust' | 'automaticApply'>;
const words = (recipe: Trusted) => (recipe.trust ? TRUST_LABELS[recipe.trust] : recipe.automaticApply === false ? NO_TRUST_LABEL : UNSIGNED_LABEL);
const tone = (recipe: Trusted): StatusTone =>
  recipe.trust === 'official' ? 'accent' : recipe.trust === 'verified' ? 'info' : recipe.trust === 'unverified' ? 'danger' : 'neutral';

/** The level as a small chip, on every recipe in a list. */
export function TrustBadge({ recipe }: { recipe: Trusted }) {
  return <StatusChip tone={tone(recipe)}>{words(recipe).label}</StatusChip>;
}

/** The level with what it means, at the top of a recipe. Unverified gets the weight of a warning. */
export function TrustNote({ recipe }: { recipe: Trusted }) {
  const warning = recipe.trust === 'unverified';
  return (
    <div data-testid="recipe-trust" role={warning ? 'alert' : undefined}
      className={warning ? 'mt-3 rounded-sm2 border border-danger bg-surface/60 p-3 text-danger' : 'mt-3 text-muted'}>
      <TrustBadge recipe={recipe} />
      <p className="mt-1.5 text-[0.82em]">{words(recipe).about}</p>
    </div>
  );
}

/** Developer mode: send this recipe file in. Nothing leaves the device before the press. */
export function SendDraft({ recipeId }: { recipeId: string }) {
  const [state, setState] = useState<'idle' | 'sending' | RecipeDraftSendResult>('idle');
  const sent = typeof state === 'object' && state.ok;
  const send = () => {
    if (state === 'sending' || sent) return;
    setState('sending');
    window.loadkit.sendRecipeDraft(recipeId).then(setState).catch(() => setState({ ok: false, error: 'network' }));
  };
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ focusKey: 'recipe-draft-send', onEnterPress: send, onFocus: centerOnFocus });
  return (
    <section className="mt-8">
      <button ref={ref} onClick={send} data-focusable="true"
        className={`focus-ring rounded-sm2 border border-line-strong bg-surface px-5 py-2.5 font-display text-[0.82em]
          font-semibold uppercase tracking-wide text-fg transition-colors hover:bg-surface-2 ${focused ? 'is-focused' : ''}`}>
        {state === 'sending' ? 'Sending…' : sent ? 'Sent for review' : 'Send for review'}
      </button>
      <p className="mt-2 text-[0.78em] text-muted-2">Sends this recipe file and your invite code to Loadkit, and nothing else.</p>
      {typeof state === 'object' && !state.ok ? <p role="alert" className="mt-2 text-[0.82em] text-danger">{DRAFT_SEND_ERRORS[state.error]}</p> : null}
    </section>
  );
}
