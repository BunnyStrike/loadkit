import { useEffect, useState } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import QRCode from 'qrcode';
import type { LibraryGame } from '@shared/types';
import {
  KIND_LABELS, MAX_TIP_BODY_CHARS, MAX_TIP_GAME_NAME_CHARS, MAX_TIP_LINKS, SUBMISSION_KINDS,
  TIP_HANDOFF_BODY, TIP_PANEL_TITLE, TIP_SENDS,
  type SubmissionKind, type TipContext, type TipDraft, type TipResult,
} from '@shared/submission';
import { tipHandoffUrl } from '@shared/tip-url';
import { FocusProvider } from '../lib/FocusProvider';

type SendState = 'editing' | 'sending' | 'sent' | 'rate-limited' | 'refused' | 'failed';

// Same "no themed token for this" idiom RecipeView/GameDetails/Login already use, rather than
// inventing a token for one screen.
const WARN = 'text-[color:var(--danger,#ff5f6d)]';

const FIELD_LABEL = 'font-display text-[0.72em] font-medium uppercase tracking-wide text-muted';
const FIELD_HINT = 'text-[0.74em] text-muted-2';
const FIELD_INPUT = 'focus-ring rounded-sm2 border border-line bg-[rgba(20,23,30,0.8)] px-3.5 py-2.5 ' +
  'text-[0.9em] text-fg outline-hidden transition-colors placeholder:text-muted-2 focus-within:border-line-strong';

// Focus keys. Every one of these is registered by a real useFocusable below - a FocusProvider
// value or a setFocus target that nothing registered is a dead key, which is exactly the bug
// GameDetails' own header comment records (Norigin holds a key with no owner, every D-pad press
// aborts, measured on the Steam Machine).
const ROOT_KEY = 'tip-panel-root';
const DONE_ROOT_KEY = 'tip-done-root';
const SEND_KEY = 'tip-panel::send';
const DONE_KEY = 'tip-panel::done';
const QR_CLOSE_KEY = 'tip-panel::qr-close';
const RESOLVING_CLOSE_KEY = 'tip-panel::resolving-close';

/** The catalog refuses the WHOLE submission on a link it cannot parse as http(s) (parseLinks in
 *  apps/loadkit-catalog/lib/submission-handlers.ts), so `reddit.com/r/deadspace` typed without a
 *  scheme costs the user everything they wrote. Checked here, mirroring that function, so the
 *  form can say what to change instead of handing back a retry that will never work. */
function isSendableLink(raw: string): boolean {
  if (raw.length > 500) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** COPIED from the catalog's EMAIL_RE, which is itself Payload's own email-field regex. Being
 *  LOOSER than the server is the trap this replaces: an address this accepted and the catalog
 *  did not was silently dropped there (the tip still stores, see contactOf), so the user believed
 *  they had left a way to be reached and had not. Matching exactly means what this screen accepts
 *  is what gets written. Same words and same check as the site's looksLikeEmail. */
function looksLikeEmail(raw: string): boolean {
  return /^(?!.*\.\.)[\w!#$%&'*+/=?^`{|}~-](?:[\w!#$%&'*+/=?^`{|}~.-]*[\w!#$%&'*+/=?^`{|}~-])?@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/i.test(raw);
}

function Btn({ id, focusKey, label, variant = 'secondary', disabled, onPress }: {
  id: string; focusKey: string; label: string;
  variant?: 'primary' | 'secondary'; disabled?: boolean; onPress: () => void;
}) {
  const { ref, focused } = useFocusable({ focusKey, onEnterPress: disabled ? undefined : onPress });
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

/** The terminal states (sent / rate-limited). Its OWN registered root and its own mount focus,
 *  not a bare <p> and a button: the form's root and every control it held have just unmounted,
 *  so without this a controller user is left on a screen with no owned focus key and no way
 *  back. Same stranded-focus fix ApplyPreviewPanel (RecipeView.tsx) already uses. */
function TipTerminal({ message, onClose }: { message: string; onClose: () => void }) {
  const { ref, focusKey } = useFocusable({
    focusKey: DONE_ROOT_KEY, trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
  });
  useEffect(() => { setFocus(DONE_KEY); }, []);
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="mx-auto max-w-lg p-5">
        <p className="text-[0.95em] text-fg">{message}</p>
        <div className="mt-4">
          <Btn id="tip-done" focusKey={DONE_KEY} label="Done" onPress={onClose} />
        </div>
      </div>
    </FocusProvider>
  );
}

/** The neutral state's CONTENT while `submission.context(...)` is still in flight. No text inputs
 *  and no Send button - nothing that could take focus and then vanish a moment later when the
 *  real branch resolves. It keeps a focusable Close so a controller user is never trapped here.
 *
 *  A plain fragment, NOT a component with its own `useFocusable` root, and that is the whole
 *  point: it renders INSIDE TipPanel's own root `<div ref={ref}>` (see the single return below).
 *  The previous version returned a sibling component instead, so on the FIRST commit - which is
 *  always this state, because `contextSettled` starts false - TipPanel's root ref attached to no
 *  element at all. Norigin registers a focusable on mount and read `node: null`, warned
 *  "Component added without a node reference... may cause lost focus", and its repair effect only
 *  re-runs when its own dependencies change: at this call site every one of them is stable, so
 *  the root stayed node-less FOREVER. That root is this panel's `isFocusBoundary`, which is
 *  precisely the thing a null node breaks. This app has no lint script and no eslint config, so
 *  nothing automated would have caught it.
 *
 *  This state also exists for an earlier finding: the OLD null-context fallback rendered the
 *  pointer form (`context?.presentation ?? mode`, with `mode` hard-coded 'desktop' by the only
 *  real caller) and focused SEND_KEY, which then vanished under the controller's thumb the moment
 *  context resolved to big-picture. That is the Norigin dead-focus-key bug this file documents at
 *  ROOT_KEY: flashing a text form at a controller user and moving focus out from under them. */
function ResolvingContent({ onClose }: { onClose: () => void }) {
  return (
    <>
      <h2 className="font-display text-[1.1em] font-semibold text-fg">{TIP_PANEL_TITLE}</h2>
      <p className="mt-2 text-[0.9em] text-fg">One moment.</p>
      <div className="mt-5">
        <Btn id="tip-resolving-close" focusKey={RESOLVING_CLOSE_KEY} label="Close" onPress={onClose} />
      </div>
    </>
  );
}

/** The tip form on the game details screen (LOAD user-submissions Task 10 / Task 11). Three
 *  states: a brief neutral "resolving" state (TipResolving above) while the async context fetch
 *  is in flight; then, once it resolves, either the pointer-mode form below or a controller
 *  session's (Game Mode) QR handoff to `getloadkit.com/tip/`, via tipHandoffUrl from
 *  shared/tip-url.ts - typing a paragraph on VirtualKeyboard's three rows of lowercase letters is
 *  not realistic. Which of the latter two renders is decided by `context.presentation` (the
 *  resolved, authoritative signal) - see the `isBigPicture` comment below for the one remaining,
 *  currently-inert, case where `mode` still matters.
 *
 *  A submission is evidence, never a recipe - nothing here reads or writes applicableRecipes,
 *  recipeApplyStatus, verifiedOn or published. */
export function TipPanel({ entry, mode, onClose }: {
  entry: LibraryGame;
  mode: 'desktop' | 'big-picture';
  onClose: () => void;
}) {
  // A REGISTERED root with mount focus, like every other screen. An earlier version called
  // useFocusable with no focusKey and no forceFocus and never called setFocus, which is the
  // exact dead-D-pad state GameDetails' header comment documents - and this panel is reachable
  // in Game Mode today, so "pointer mode only" was never a defence.
  const { ref, focusKey } = useFocusable({
    focusKey: ROOT_KEY, trackChildren: true, saveLastFocusedChild: true, isFocusBoundary: true, forceFocus: true,
  });
  const [context, setContext] = useState<TipContext | null>(null);
  const [kind, setKind] = useState<SubmissionKind>('game-fix');
  const [body, setBody] = useState('');
  const [links, setLinks] = useState('');
  const [contact, setContact] = useState('');
  const [state, setState] = useState<SendState>('editing');
  // The generated QR data URL for the big-picture handoff, below. A separate piece of state
  // (rather than deriving it inline) because QRCode.toDataURL is async - the render that decides
  // to show the QR block and the render that actually has the image are not the same one.
  const [qr, setQr] = useState<string | null>(null);
  // Distinct from `context === null`: that also covers the settled-but-failed case (the bridge
  // call rejected, so `.catch` below sets context to null permanently) which is NOT the transient
  // in-flight window this exists to catch - a permanently failed fetch has to fall back to `mode`
  // and render something usable (see the "renders even when the context call rejects" test),
  // never sit on TipResolving forever with no way to reach the real form. Flips true exactly once,
  // in the effect's `.finally` below, regardless of whether the fetch resolved or rejected.
  const [contextSettled, setContextSettled] = useState(false);

  // WHICH LAUNCHER THIS GAME CAME FROM, not how Loadkit was started. Only the renderer holds the
  // LibraryGame, so main cannot answer this; `installed.store` is produced by main's own
  // scanners and its four values are the closed LAUNCHERS set ipc.ts validates against, so a
  // compromised renderer cannot put an arbitrary word in an `observed` context row.
  const launcher = entry.installed.store;

  useEffect(() => {
    // ipcRenderer.invoke REJECTS when no handler is registered (main registers these inside its
    // whenReady block, after telemetry), so this needs the same .catch App.tsx:176/190 uses.
    // Without one the panel renders its disclosure block with no values and logs an unhandled
    // rejection. `.finally` marks the fetch settled either way - see contextSettled's own comment
    // for why that has to be tracked separately from `context` itself.
    // `window.loadkit?.` , not `window.loadkit.`: a missing preload (the bridge is not injected in
    // every window, and a load failure leaves it undefined) makes the bare form throw
    // SYNCHRONOUSLY inside the effect, where the `.catch` below cannot see it - the panel would
    // then never settle and sit on the resolving state forever. The sibling calls two files over
    // (App.tsx's `window.loadkit?.recipeApplyStatus`) already use the optional chain. The
    // `?? Promise.resolve(null)` keeps the `.finally` reachable in that case, so the panel falls
    // through to its no-context branch instead of hanging.
    void (window.loadkit?.submission?.context(launcher) ?? Promise.resolve(null))
      .then(setContext).catch(() => setContext(null))
      .finally(() => setContextSettled(true));
  }, [launcher]);

  // The DISPLAY name only, and always known - never entry.installed.installDir. entry.game (the
  // catalog match) is null for a manually-added or unlisted game; installed.name still names it,
  // which matters most for exactly the 'app-request' kind ("an app Loadkit should list"). The
  // same resolved value is both shown here and sent below, so what the screen says and what
  // leaves the machine are the same name, never two.
  const displayName = entry.game?.name ?? entry.installed.name;

  // True for exactly the transient window this fix targets: the IPC round trip is still in
  // flight. False the instant it settles, whether that settling produced a real context or (on a
  // rejected bridge call) null - see contextSettled's own comment. Drives the early return below
  // that renders TipResolving instead of either real branch.
  const isResolving = !contextSettled;

  // Which branch to render, once context has settled (the transient in-flight window before that
  // is handled entirely by the early `isResolving` return below, which renders TipResolving
  // instead of either branch - see its own doc comment for the bug that fix addresses):
  // `context.presentation` when the fetch actually produced a context, falling back to `mode`
  // only for the settled-but-failed case (the bridge call rejected, so `context` is permanently
  // null - see the "renders even when the context call rejects" test). `presentation` is what
  // main resolved via resolveWindowMode(...).fullscreen and is the same value that goes into both
  // the QR payload and TIP_SENDS' own "window mode" disclosure line, so branching on it makes it
  // impossible for the rendered branch and the disclosed presentation to disagree.
  //
  // `mode` PROP STATUS: no longer read for the transient in-flight window (TipResolving owns
  // that now - see its doc comment for why the old `?? mode` fallback was the bug). It is still
  // read here, but only as the last-resort fallback after a permanently failed context fetch -
  // App.tsx renders <GameDetails> with no `mode` prop at all, so that fallback is hard-coded
  // 'desktop' for every real caller today. The prop stays on the signature (Task 10's tests and
  // this component's existing callers pass it) and still has this one real use.
  const isBigPicture = (context?.presentation ?? mode) === 'big-picture';

  // The handoff URL, built from the DISPLAY name only - never entry.installed.installDir. `id` IS
  // the catalog slug (GameEntry has no separate `slug` field - `send()` below resolves the same
  // field the same way). Null until context resolves, since tipHandoffUrl needs it to stamp the
  // machine fields the site prefills.
  const handoff = context
    ? tipHandoffUrl(context, { slug: entry.game?.id ?? null, name: displayName })
    : null;

  useEffect(() => {
    if (!handoff) return;
    // toDataURL, not a canvas ref: an <img src> renders under jsdom, so the QR is testable.
    void QRCode.toDataURL(handoff).then(setQr);
  }, [handoff]);

  // Targets whichever leaf is actually on screen, in EVERY state including the resolving one -
  // which now lives inside this component's own root (see ResolvingContent) rather than in a
  // sibling with its own root and its own mount-focus effect. All three states are keys this
  // component registers, so this never calls setFocus on an unregistered leaf, and depending on
  // `isResolving` makes it re-run the instant context resolves, so focus never lingers on a key
  // belonging to a state that is no longer showing.
  useEffect(() => {
    setFocus(isResolving ? RESOLVING_CLOSE_KEY : isBigPicture ? QR_CLOSE_KEY : SEND_KEY);
  }, [isResolving, isBigPicture]);

  const linkLines = links.split('\n').map((l) => l.trim()).filter(Boolean);
  const linkProblem = linkLines.length > MAX_TIP_LINKS
    ? `Up to ${MAX_TIP_LINKS} links. Remove ${linkLines.length - MAX_TIP_LINKS}.`
    : linkLines.some((l) => !isSendableLink(l))
      ? 'Every link needs to start with https:// or http://, or the whole tip is refused.'
      : null;
  const contactProblem = contact.trim() && !looksLikeEmail(contact.trim())
    ? 'That does not look like an email address. Fix it or leave it empty.'
    : null;
  const blocked = linkProblem ?? contactProblem;

  async function send() {
    if (!body.trim() || blocked) return;
    setState('sending');
    const draft: TipDraft = {
      kind,
      body,
      // Capped at the catalog's NAME_RE limit. A game name this long is a scanner artefact, not
      // something anyone typed, and refusing the whole tip over a field the user never touched is
      // the worst possible trade. tipHandoffUrl truncates the QR handoff's `title` to the SAME
      // limit, so the two paths can no longer disagree about the same name.
      gameName: displayName.slice(0, MAX_TIP_GAME_NAME_CHARS),
      // GameEntry has no `slug` field - its `id` IS the catalog slug (see bench-types.ts's
      // BenchmarkTarget.gameSlug comment: AppEntry.id / GameEntry.id are both `doc.slug` on the
      // backend). Null when there is no catalog match at all.
      gameSlug: entry.game?.id ?? null,
      links: linkLines,
      contact: contact.trim() || null,
    };
    try {
      const res: TipResult = await window.loadkit.submission.send(draft, launcher);
      setState(res.ok ? 'sent'
        : res.error === 'rate-limited' ? 'rate-limited'
          : res.error === 'network' ? 'failed'
            : 'refused');
    } catch {
      // The bridge itself rejected (no handler registered). Without this the panel sat in
      // 'sending' forever with Send disabled, and everything the user wrote was unrecoverable.
      setState('failed');
    }
  }

  // The terminal states swap the WHOLE panel out for TipTerminal, which owns its own registered
  // root and its own mount focus (see its doc comment). Deliberately before the single return
  // below: every control this root holds has just become irrelevant, and leaving them registered
  // is how a controller ends up focused on a Send button for a tip that is already sent.
  if (state === 'sent') {
    return <TipTerminal message="Thank you. Someone reads every one of these." onClose={onClose} />;
  }
  if (state === 'rate-limited') {
    return <TipTerminal message="You have already sent a few. Try again later." onClose={onClose} />;
  }

  // ONE root element for all three states, and it is rendered on EVERY commit including the very
  // first. That is the fix for the node-less-focusable bug: `contextSettled` starts false, so the
  // first commit is always the resolving state, and while that state was a SIBLING component this
  // root's `ref` attached to nothing. Norigin registered the focusable with `node: null`, warned
  // at runtime, and its repair effect never re-ran (every dependency at this call site is stable),
  // so the panel's `isFocusBoundary` root carried a null node for the rest of its life. Choosing
  // the CONTENT rather than choosing which root to return keeps the ref attached from the first
  // paint onward, and keeps this component's focus keys in one place.
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="mx-auto max-w-lg p-5">
        {isResolving ? <ResolvingContent onClose={onClose} /> : isBigPicture ? (
          // Game Mode: no form, no text inputs. VirtualKeyboard is three rows of lowercase
          // letters, and a paragraph-length tip is not going to be typed on it - the QR (and the
          // URL beneath it, for a phone that will not scan) hand the whole thing off to a real
          // keyboard instead.
          <>
            <h2 className="font-display text-[1.1em] font-semibold text-fg">{TIP_PANEL_TITLE}</h2>
            <p className="mt-2 text-[0.9em] text-fg">{TIP_HANDOFF_BODY}</p>
            {qr ? <img src={qr} alt="Tip QR code" className="mt-4 h-56 w-56" /> : null}
            <p className={`mt-4 ${FIELD_HINT}`}>Or type this address into your phone's browser:</p>
            {/* Shown in full so a reader whose phone will not scan can type it. */}
            <span data-testid="tip-handoff-url" className="mt-1 block break-all text-[0.82em] text-fg">
              {handoff}
            </span>
            <div className="mt-5">
              <Btn id="tip-qr-close" focusKey={QR_CLOSE_KEY} label="Close" onPress={onClose} />
            </div>
          </>
        ) : (
          <>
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
                {/* Hard-capped at the catalog's MAX_TEXT_CHARS. Over it, the server refuses the
                    whole submission, so an uncapped field is a way to lose a long, careful tip. */}
                <textarea aria-label="What happened" rows={6} value={body} maxLength={MAX_TIP_BODY_CHARS}
                  onChange={(e) => setBody(e.target.value)} className={FIELD_INPUT} />
                <span className={FIELD_HINT}>{body.length} of {MAX_TIP_BODY_CHARS} characters.</span>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className={FIELD_LABEL}>Links, one per line</span>
                <textarea aria-label="Links, one per line" rows={2} value={links}
                  onChange={(e) => setLinks(e.target.value)} className={FIELD_INPUT} />
                <span className={FIELD_HINT}>
                  Up to {MAX_TIP_LINKS}, one per line. Full URLs only, like https://example.com/thread.
                </span>
                {linkProblem ? <span className={`text-[0.78em] ${WARN}`}>{linkProblem}</span> : null}
              </label>

              <label className="flex flex-col gap-1.5">
                <span className={FIELD_LABEL}>Your email, optional</span>
                <input aria-label="Your email, optional" type="email" value={contact}
                  onChange={(e) => setContact(e.target.value)} className={FIELD_INPUT} />
                {contactProblem ? <span className={`text-[0.78em] ${WARN}`}>{contactProblem}</span> : null}
              </label>
            </div>

            {/* The disclosure and the payload shown as one thing: the promised list AND the values
                actually resolved on this machine. A generic promise is what lets the two drift, so
                all FIVE promised context fields are named here, not four. Main now REUSES exactly
                this resolved snapshot when it sends (registerSubmissionIpc caches what it
                disclosed), so these values and the stored row cannot disagree - it used to
                re-resolve at send time, and `presentation` changes the moment the user switches
                between Game Mode and the desktop window. */}
            <section className="mt-4 rounded-sm2 border border-line-strong bg-surface/60 p-3">
              <h3 className="font-display text-[0.72em] font-semibold uppercase tracking-wider text-muted">What this sends</h3>
              <ul className="mt-1.5 space-y-0.5 text-[0.82em] text-fg">
                {TIP_SENDS.map((line) => <li key={line}>{line}</li>)}
              </ul>
              {context ? (
                <p className="mt-2 text-[0.78em] text-muted">
                  From this machine: Loadkit {context.appVersion}, {context.platform}, {context.deviceClass},
                  {' '}installed via {context.launcher}, {context.presentation} window mode.
                </p>
              ) : null}
            </section>

            <div className="mt-4 flex gap-3">
              <Btn id="tip-send" focusKey={SEND_KEY} label="Send" variant="primary"
                disabled={state === 'sending' || !body.trim() || blocked !== null} onPress={() => void send()} />
              <Btn id="tip-cancel" focusKey="tip-panel::cancel" label="Cancel" onPress={onClose} />
            </div>
            {/* A refusal and a network failure need DIFFERENT copy: one is worth retrying unchanged
                and the other never is. One "try again" for both is a permanent dead end. */}
            {state === 'failed' ? (
              <p className={`mt-3 text-[0.85em] ${WARN}`}>
                That did not reach us. Check your connection and send it again.
              </p>
            ) : null}
            {/* The email is NOT named here any more: the catalog stores the tip and drops an
                address it cannot validate rather than refusing (contactOf), so it can no longer be
                the reason for a refusal, and sending someone to check a field that is fine is how
                a dead end gets longer. */}
            {state === 'refused' ? (
              <p className={`mt-3 text-[0.85em] ${WARN}`}>
                The site would not accept that as written, so sending it again will not help. Check that
                every link starts with https://, that there are no more than {MAX_TIP_LINKS} of them, and
                that the tip is under {MAX_TIP_BODY_CHARS} characters.
              </p>
            ) : null}
          </>
        )}
      </div>
    </FocusProvider>
  );
}
