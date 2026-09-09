import { useEffect, useState } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { LibraryGame } from '@shared/types';
import {
  KIND_LABELS, SUBMISSION_KINDS, TIP_PANEL_TITLE, TIP_SENDS,
  type SubmissionKind, type TipContext, type TipDraft, type TipResult,
} from '@shared/submission';
import { FocusProvider } from '../lib/FocusProvider';

type SendState = 'editing' | 'sending' | 'sent' | 'rate-limited' | 'failed';

// Same "no themed token for this" idiom RecipeView/GameDetails/Login already use, rather than
// inventing a token for one screen.
const WARN = 'text-[color:var(--danger,#ff5f6d)]';

const FIELD_LABEL = 'font-display text-[0.72em] font-medium uppercase tracking-wide text-muted';
const FIELD_INPUT = 'focus-ring rounded-sm2 border border-line bg-[rgba(20,23,30,0.8)] px-3.5 py-2.5 ' +
  'text-[0.9em] text-fg outline-hidden transition-colors placeholder:text-muted-2 focus-within:border-line-strong';

function Btn({ id, label, variant = 'secondary', disabled, onPress }: {
  id: string; label: string; variant?: 'primary' | 'secondary'; disabled?: boolean; onPress: () => void;
}) {
  const { ref, focused } = useFocusable({ onEnterPress: disabled ? undefined : onPress });
  return (
    <button ref={ref} type="button" data-testid={id} data-focusable="true" disabled={disabled} onClick={onPress}
      className={`focus-ring rounded-sm2 px-5 py-2.5 font-display text-[0.82em] font-semibold uppercase tracking-wide
        transition-colors disabled:cursor-not-allowed disabled:opacity-50
        ${variant === 'primary' ? 'bg-accent text-accent-ink' : 'border border-line-strong bg-surface text-fg hover:bg-surface-2'}
        ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

/** The pointer-mode (desktop) tip form on the game details screen (LOAD user-submissions
 *  Task 10). `mode` is accepted so callers can pass it through unconditionally, but this task
 *  only implements the 'desktop' branch - Task 11 adds a 'big-picture' QR handoff branch for a
 *  chromeless/gamepad-only session, using tipHandoffUrl from shared/tip-url.ts.
 *
 *  A submission is evidence, never a recipe - nothing here reads or writes applicableRecipes,
 *  recipeApplyStatus, verifiedOn or published. */
export function TipPanel({ entry, mode: _mode, onClose }: {
  entry: LibraryGame;
  mode: 'desktop' | 'big-picture';
  onClose: () => void;
}) {
  const { ref, focusKey } = useFocusable({ trackChildren: true, isFocusBoundary: true });
  const [context, setContext] = useState<TipContext | null>(null);
  const [kind, setKind] = useState<SubmissionKind>('game-fix');
  const [body, setBody] = useState('');
  const [links, setLinks] = useState('');
  const [contact, setContact] = useState('');
  const [state, setState] = useState<SendState>('editing');

  useEffect(() => { void window.loadkit.submission.context().then(setContext); }, []);

  // The DISPLAY name only, and always known - never entry.installed.installDir. entry.game (the
  // catalog match) is null for a manually-added or unlisted game; installed.name still names it,
  // which matters most for exactly the 'app-request' kind ("an app Loadkit should list"). The
  // same resolved value is both shown here and sent below, so what the screen says and what
  // leaves the machine are the same name, never two.
  const displayName = entry.game?.name ?? entry.installed.name;

  async function send() {
    if (!body.trim()) return;
    setState('sending');
    const draft: TipDraft = {
      kind,
      body,
      gameName: displayName,
      // GameEntry has no `slug` field - its `id` IS the catalog slug (see bench-types.ts's
      // BenchmarkTarget.gameSlug comment: AppEntry.id / GameEntry.id are both `doc.slug` on the
      // backend). Null when there is no catalog match at all.
      gameSlug: entry.game?.id ?? null,
      links: links.split('\n').map((l) => l.trim()).filter(Boolean),
      contact: contact.trim() || null,
    };
    const res: TipResult = await window.loadkit.submission.send(draft);
    setState(res.ok ? 'sent' : res.error === 'rate-limited' ? 'rate-limited' : 'failed');
  }

  if (state === 'sent' || state === 'rate-limited') {
    return (
      <div className="mx-auto max-w-lg p-5">
        <p className="text-[0.95em] text-fg">
          {state === 'sent' ? 'Thank you. Someone reads every one of these.' : 'You have already sent a few. Try again later.'}
        </p>
        <div className="mt-4">
          <Btn id="tip-done" label="Done" onPress={onClose} />
        </div>
      </div>
    );
  }

  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="mx-auto max-w-lg p-5">
        <h2 className="font-display text-[1.1em] font-semibold text-fg">{TIP_PANEL_TITLE}</h2>
        <p className="mt-1 text-[0.82em] text-muted">About {displayName}</p>

        <div className="mt-4 flex flex-col gap-3.5">
          <label className="flex flex-col gap-1.5">
            <span className={FIELD_LABEL}>What is this about</span>
            <select aria-label="What is this about" value={kind}
              onChange={(e) => setKind(e.target.value as SubmissionKind)}
              className={FIELD_INPUT}>
              {SUBMISSION_KINDS.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
            </select>
          </label>

          <label className="flex flex-col gap-1.5">
            <span className={FIELD_LABEL}>What happened</span>
            <textarea aria-label="What happened" rows={6} value={body}
              onChange={(e) => setBody(e.target.value)} className={FIELD_INPUT} />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className={FIELD_LABEL}>Links, one per line</span>
            <textarea aria-label="Links, one per line" rows={2} value={links}
              onChange={(e) => setLinks(e.target.value)} className={FIELD_INPUT} />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className={FIELD_LABEL}>Your email, optional</span>
            <input aria-label="Your email, optional" type="email" value={contact}
              onChange={(e) => setContact(e.target.value)} className={FIELD_INPUT} />
          </label>
        </div>

        {/* The disclosure and the payload shown as one thing: the promised list AND the values
            actually resolved on this machine. A generic promise is what lets the two drift. */}
        <section className="mt-4 rounded-sm2 border border-line-strong bg-surface/60 p-3">
          <h3 className="font-display text-[0.72em] font-semibold uppercase tracking-wider text-muted">What this sends</h3>
          <ul className="mt-1.5 space-y-0.5 text-[0.82em] text-fg">
            {TIP_SENDS.map((line) => <li key={line}>{line}</li>)}
          </ul>
          {context ? (
            <p className="mt-2 text-[0.78em] text-muted">
              From this machine: Loadkit {context.appVersion}, {context.platform}, {context.deviceClass}, launched via {context.launcher}.
            </p>
          ) : null}
        </section>

        <div className="mt-4 flex gap-3">
          <Btn id="tip-send" label="Send" variant="primary" disabled={state === 'sending' || !body.trim()} onPress={() => void send()} />
          <Btn id="tip-cancel" label="Cancel" onPress={onClose} />
        </div>
        {state === 'failed' ? <p className={`mt-3 text-[0.85em] ${WARN}`}>That did not go through. Try again.</p> : null}
      </div>
    </FocusProvider>
  );
}
