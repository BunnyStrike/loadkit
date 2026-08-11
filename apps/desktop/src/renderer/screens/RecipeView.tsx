import { useEffect, useState } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { RecipeEntry, StepEntry } from '@shared/types';
import { KNOWN_STEP_KINDS } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { useFocusScroll } from '../lib/useFocusScroll';

// Same "no themed token for this" idiom Login.tsx already uses for its error text
// (`var(--danger, #ff5f6d)`) — reused here rather than a hardcoded Tailwind color, and rather
// than inventing a new token for one screen.
const WARN = 'text-[color:var(--danger,#ff5f6d)]';
const WARN_BORDER = 'border-[color:var(--danger,#ff5f6d)]';

/** Plain text, paragraphs split on blank lines. Text, NOT html — the feed sends plain text
 *  precisely so nothing here needs dangerouslySetInnerHTML. */
function Prose({ text, className }: { text: string; className?: string }) {
  return (
    <div className={className}>
      {text.split(/\n{2,}/).map((para, i) => (
        <p key={i} className="mt-2 text-[0.88em] leading-relaxed text-muted first:mt-0">{para}</p>
      ))}
    </div>
  );
}

// Human labels for StepEntry.target. Wire data — same reasoning as StepEntry.kind (see
// shared/types.ts): a value this build does not recognise must still show something, via the
// raw-string fallback below, rather than vanish. Motivating case (research doc "Step kinds the
// schema does not have" #2): a Heroic-launched Epic game's Steam shortcut runs Heroic, so
// Steam's launch-options box never reaches the game — the env var/version has to go into
// Heroic's own settings instead. A user who sees the value but not its destination will type it
// into the wrong box and conclude the fix doesn't work.
const TARGET_LABELS: Record<string, string> = {
  'steam-launch-options': 'Steam → Launch Options',
  'heroic-env': 'Heroic → Settings → Advanced (environment variables)',
  'heroic-wine-version': 'Heroic → Settings → Wine/Proton version',
  'prefix-env': 'Set inside the Wine/Proton prefix environment',
};
function targetLabel(target: string): string {
  return TARGET_LABELS[target] ?? target;
}
function TargetTag({ target }: { target?: string }) {
  if (!target) return null;
  return (
    <div className="mb-1 font-display text-[0.72em] font-semibold uppercase tracking-wide text-accent">
      {targetLabel(target)}
    </div>
  );
}

// A step kind added to the backend AFTER this binary shipped (KNOWN_STEP_KINDS is this build's
// list, not the wire contract). Say so rather than rendering nothing — a silently missing step
// leaves someone following an incomplete fix and believing they finished it.
function UnknownStepPlaceholder({ kind }: { kind: string }) {
  return (
    <p className={`rounded-sm2 border ${WARN_BORDER} p-2.5 text-[0.85em] ${WARN}`}>
      This step needs a newer version of Loadkit ({kind}).
    </p>
  );
}

/** Renders ONE step's payload. Every action the user takes comes from here — prose fields
 *  never restate a step, so this is the only place instructions are displayed. */
function StepBody({ step }: { step: StepEntry }) {
  if (!(KNOWN_STEP_KINDS as readonly string[]).includes(step.kind)) {
    return <UnknownStepPlaceholder kind={step.kind} />;
  }

  switch (step.kind as (typeof KNOWN_STEP_KINDS)[number]) {
    case 'launch-option':
      return (
        <div>
          <TargetTag target={step.target} />
          <code className="block rounded-sm2 bg-surface-2 p-2.5 font-mono text-[0.85em]">{step.launchOption}</code>
        </div>
      );
    case 'config-edit':
      return (
        <div className="font-mono text-[0.85em]">
          {/* The path root is shown because "settings.ini" alone is ambiguous — the same
              filename means a different location under each root (Proton prefix vs. install
              dir vs. user profile). */}
          <div>
            <span className="text-muted">[{step.configPathRoot ?? 'install-dir'}]</span>{' '}
            {step.configFile}
          </div>
          <div>
            {step.configKey} = {step.configValue}
            {step.configFormat ? ` (${step.configFormat})` : ''}
          </div>
        </div>
      );
    case 'game-setting':
      return (
        <div className="text-[0.88em]">
          {step.settingMenuPath ? <div className="text-muted">{step.settingMenuPath}</div> : null}
          <div>
            <strong className="text-fg">{step.settingOption}</strong>: {step.settingValue}
          </div>
        </div>
      );
    case 'deck-performance-setting':
      return (
        <div className="text-[0.88em]">
          <div className="text-muted">Steam performance overlay (per-game)</div>
          <div>
            <strong className="text-fg">{step.deckSetting}</strong>: {step.deckValue}
          </div>
        </div>
      );
    case 'artifact':
      return (
        <div className="text-[0.88em]">
          <div className="text-fg">{step.artifact?.name}</div>
          <a href={step.artifact?.originUrl} className="text-info underline">{step.artifact?.originUrl}</a>
          {/* The hash is shown so the user can verify what they downloaded before running it. */}
          <div className="mt-1 font-mono text-[0.78em] text-muted">sha256: {step.artifact?.sha256}</div>
          {step.artifactDest ? <div className="text-[0.78em] text-muted">→ {step.artifactDest}</div> : null}
        </div>
      );
    case 'proton-setting':
      return (
        <div>
          <TargetTag target={step.target} />
          <code className="block rounded-sm2 bg-surface-2 p-2.5 font-mono text-[0.85em]">{step.protonSetting}</code>
        </div>
      );
    case 'manual':
      return <p className="text-[0.88em]">{step.manualText}</p>;
    case 'prefix-dependency':
      return (
        <div className="text-[0.88em]">
          <div className="text-muted">Install via {step.depProvider ?? 'the prefix tool'}</div>
          {/* Components are copy-paste targets (Winetricks/Protontricks verb names), so each
              gets its own row rather than being run together into a sentence. */}
          <ul className="mt-1.5 space-y-1">
            {(step.depComponents ?? []).map((component, i) => (
              <li key={i} className="w-fit rounded-sm2 bg-surface-2 px-2 py-1 font-mono text-[0.85em] text-fg">
                {component}
              </li>
            ))}
          </ul>
          {/* Says where the UI lives (e.g. "Heroic per-game Settings → Winetricks") — without
              it, a user has the right verbs but no idea where to run them. */}
          {step.depNote ? <div className="mt-1.5 text-[0.78em] text-muted-2">{step.depNote}</div> : null}
        </div>
      );
    case 'firmware-setting':
      return (
        <div className="text-[0.88em]">
          <div>
            <strong className="text-fg">{step.firmwareSetting}</strong>: {step.firmwareValue}
          </div>
          {/* This kind changes device firmware — riskier and far less reversible than anything
              else in the schema. It must not read like a routine step, so it gets the SAME
              visual weight as the unverified-recipe warning at the top of the screen, not a
              muted note. */}
          {step.firmwareWarning ? (
            <p className={`mt-1.5 rounded-sm2 border ${WARN_BORDER} bg-surface/60 p-2.5 text-[0.8em] ${WARN}`}>
              {step.firmwareWarning}
            </p>
          ) : null}
        </div>
      );
    case 'prefix-exec':
      return (
        <div className="text-[0.88em]">
          <div className="text-fg">{step.prefixExecArtifact?.name}</div>
          <a href={step.prefixExecArtifact?.originUrl} className="text-info underline">{step.prefixExecArtifact?.originUrl}</a>
          {/* The hash is shown so the user can verify what they downloaded BEFORE running it —
              this is a Windows binary about to be executed, not just placed on disk. */}
          <div className="mt-1 font-mono text-[0.78em] text-muted">sha256: {step.prefixExecArtifact?.sha256}</div>
          {step.prefixExecArgs ? <div className="mt-1 font-mono text-[0.78em] text-muted">args: {step.prefixExecArgs}</div> : null}
          {step.prefixExecWorkingDir ? <div className="text-[0.78em] text-muted">in: {step.prefixExecWorkingDir}</div> : null}
          <div className={`mt-1.5 text-[0.8em] ${WARN}`}>Runs inside the game&apos;s Proton prefix, not on the host system.</div>
        </div>
      );
    default:
      // Defense in depth: KNOWN_STEP_KINDS is checked above already, but `noImplicitReturns`
      // is not enabled for this project, so a kind added to KNOWN_STEP_KINDS without a matching
      // case here would otherwise render nothing instead of falling back to the placeholder —
      // exactly the silent-drop failure this whole switch exists to prevent.
      return <UnknownStepPlaceholder kind={step.kind} />;
  }
}

function StepToggle({ index, checked, onToggle }: { index: number; checked: boolean; onToggle: () => void }) {
  // Norigin runs with DOM focus off, so nothing native brings a focused step into view — on a
  // recipe long enough to overflow `<main data-scroll-viewport>`, a D-pad/gamepad could land on
  // a StepToggle that's fully offscreen with no way to see it. Same centering FocusableTile and
  // GameTile use, wired the same way.
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ onEnterPress: onToggle, onFocus: (layout) => centerOnFocus(layout) });
  return (
    <button ref={ref} onClick={onToggle} aria-label={`Step ${index + 1}`} aria-pressed={checked}
      className={`focus-ring mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-sm2 border text-[0.7em]
        ${checked ? 'border-accent bg-accent text-accent-ink' : 'border-line-strong bg-surface'}
        ${focused ? 'is-focused' : ''}`}>
      {checked ? '✓' : ''}
    </button>
  );
}

function BackButton({ onPress }: { onPress: () => void }) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return (
    <button ref={ref} onClick={onPress}
      className={`focus-ring mt-8 rounded-sm2 border border-line-strong bg-surface px-5 py-2.5 font-display text-[0.82em]
        font-semibold uppercase tracking-wide text-fg transition-colors hover:bg-surface-2 ${focused ? 'is-focused' : ''}`}>
      Back
    </button>
  );
}

export function RecipeView({ recipe, onBack }: { recipe: RecipeEntry; onBack: () => void }) {
  const [done, setDone] = useState<Set<number>>(new Set());
  const toggle = (i: number) =>
    setDone((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i); else next.add(i);
      return next;
    });

  // A FocusProvider value that was never registered via useFocusable is a dead focus key:
  // smartNavigate looks it up in focusableComponents, finds nothing, and every D-pad/Enter
  // press silently no-ops (only the global Escape/B listener still works). Matches
  // Detail.tsx:40-43 / Settings.tsx:70-73 — a real root, tracked children, focused on mount.
  const { ref, focusKey } = useFocusable({
    focusKey: 'recipe-root', trackChildren: true, saveLastFocusedChild: true,
  });
  useEffect(() => { setFocus(focusKey); }, [focusKey]);

  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="app-shell screen-in max-w-2xl px-shell pt-7">
        <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">{recipe.title}</h1>
        <p className="mt-2 text-[0.9em] text-muted">{recipe.problem}</p>

        {/* PREREQUISITES RENDER ABOVE EVERYTHING ELSE, DELIBERATELY. These are things that must
            already be true (install Heroic, sign in to Epic, install the game) — NOT fixes, and
            NOT tickable — so this is a plain section, not a step in the <ol> below. It reads as
            a different kind of thing from "Before you start" (caveatsText): prerequisites are
            preconditions to check BEFORE following the recipe at all; caveats are limits of the
            fix itself. Different border weight + an explanatory subline keep the two from
            reading as duplicates. There is a DOM-order test on this; do not reorder for layout
            taste. */}
        {recipe.prerequisitesText ? (
          <section className="mt-5 rounded-tile border border-line-strong bg-surface/60 p-4">
            <h2 className="font-display text-[0.8em] font-semibold uppercase tracking-wider text-muted">
              What you need first
            </h2>
            <p className="mt-0.5 text-[0.72em] text-muted-2">These must already be true — they are not steps.</p>
            <Prose text={recipe.prerequisitesText} className="mt-1.5" />
          </section>
        ) : null}

        {/* An unverified recipe must NEVER look the same as a verified one — same visual
            weight as any other warning, not grey small print. */}
        {recipe.verifiedOn.length === 0 ? (
          <p className={`mt-4 rounded-sm2 border ${WARN_BORDER} bg-surface/60 p-3 text-[0.85em] ${WARN}`}>
            This fix has not been verified on any device yet. Treat it as unproven.
          </p>
        ) : null}

        {recipe.introText ? <Prose text={recipe.introText} className="mt-5" /> : null}

        {/* CAVEATS RENDER ABOVE THE STEPS, DELIBERATELY. A recipe has to tell you what it does
            NOT fix BEFORE you follow it — a limit stated after the steps is read too late to
            matter. There is a DOM-order test on this; do not reorder for layout taste. */}
        {recipe.caveatsText ? (
          <section className="mt-5 rounded-tile border border-line bg-surface/40 p-4">
            <h2 className="font-display text-[0.8em] font-semibold uppercase tracking-wider text-muted">
              Before you start
            </h2>
            <Prose text={recipe.caveatsText} className="mt-1.5" />
          </section>
        ) : null}

        <ol className="mt-6 space-y-4">
          {recipe.steps.map((step, i) => (
            <li key={i} className="flex gap-3 rounded-tile border border-line bg-surface/40 p-3.5">
              <StepToggle index={i} checked={done.has(i)} onToggle={() => toggle(i)} />
              <div className="min-w-0 flex-1">
                <StepBody step={step} />
                {step.note ? <p className="mt-1.5 text-[0.78em] text-muted-2">{step.note}</p> : null}
              </div>
            </li>
          ))}
        </ol>

        {recipe.provenance.length > 0 ? (
          <section className="mt-8">
            <h2 className="font-display text-[1em] font-semibold text-fg">Where this comes from</h2>
            <ul className="mt-2 space-y-1.5 text-[0.85em]">
              {recipe.provenance.map((p, i) => (
                // Indexed, not p.url — two entries can cite the same URL for different claims.
                <li key={i}>
                  <a href={p.url} className="text-info underline">{p.title ?? p.url}</a>
                  <span className="text-muted"> — <span className="text-fg">{p.supports}</span></span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {recipe.verifiedOn.length > 0 ? (
          <section className="mt-8">
            <h2 className="font-display text-[1em] font-semibold text-fg">Verified on</h2>
            <ul className="mt-2 space-y-1.5 text-[0.85em]">
              {recipe.verifiedOn.map((v, i) => (
                <li key={i}>
                  <span className="font-mono text-fg">{v.deviceClass}</span> on {v.date}
                  {v.versions ? ` (${v.versions})` : ''}: {v.observed}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <BackButton onPress={onBack} />
      </div>
    </FocusProvider>
  );
}
