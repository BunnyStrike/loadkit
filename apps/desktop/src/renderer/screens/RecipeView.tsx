import { useEffect, useState } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { ApplyRecipeResult, PlanRecipeApplyResult, RecipeApplyStatus, RecipeEntry, StepEntry } from '@shared/types';
import { KNOWN_STEP_KINDS } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { useFocusScroll } from '../lib/useFocusScroll';
import { needsPress, suppressAutoApply } from '../lib/prelaunch';
import { StatusChip } from '@novalite/rig-ui';
import { applyStatusTone } from '../components/GameStateChip';
import { Screen } from '../components/Screen';
import { SendDraft, TrustNote } from '../components/RecipeTrust';

// Manual-step tick state used to live in a plain `useState` here, so navigating away (Back, or
// the global Escape handler) and back reset every checkbox — annoying on a recipe with several
// manual steps worked through across multiple sessions. There's no apply-engine IPC for this
// (the journal only tracks automatable config-edit/artifact changes, not free-text manual
// steps), so rather than add main-process surface for it, it's persisted the same way theme.ts
// persists its own per-user UI state: localStorage, `loadkit:`-prefixed. Guarded because
// localStorage can throw in a locked-down webview — losing the tick state is fine; crashing the
// screen is not.
function readDoneSteps(recipeId: string): Set<number> {
  try {
    const raw = window.localStorage.getItem(`loadkit:recipe-steps-done:${recipeId}`);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((n): n is number => typeof n === 'number')) : new Set();
  } catch {
    return new Set();
  }
}
function writeDoneSteps(recipeId: string, done: Set<number>): void {
  try {
    window.localStorage.setItem(`loadkit:recipe-steps-done:${recipeId}`, JSON.stringify([...done]));
  } catch {
    // Best-effort persistence — see readDoneSteps.
  }
}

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
    <p className={`rounded-sm2 border border-danger p-2.5 text-[0.85em] text-danger`}>
      This step needs a newer version of Loadkit ({kind}).
    </p>
  );
}

/** Renders ONE step's payload. Every action the user takes comes from here — prose fields
 *  never restate a step, so this is the only place instructions are displayed. */
/** Renders the destructive-change warning for an artifact that MODIFIES or REPLACES existing
 *  files, rather than only adding new ones. Deliberately given the same visual weight as the
 *  firmware warning: "drops a DLL next to the game" and "rewrites the game's main executable"
 *  are not the same act and must not look the same.
 *
 *  An empty/absent `mutates` renders nothing — an empty warning is worse than none, because it
 *  looks like the check ran and found something. */
function MutatesWarning({ artifact }: { artifact?: StepEntry['artifact'] }) {
  const mutates = artifact?.mutates ?? [];
  if (mutates.length === 0) return null;
  return (
    <div className={`mt-1.5 rounded-sm2 border border-danger bg-surface/60 p-2.5 text-[0.8em] text-danger`}>
      <div className="font-semibold">This changes files the game already has:</div>
      <ul className="mt-1 space-y-0.5">
        {mutates.map((m, i) => (
          <li key={i} className="font-mono text-[0.95em]">
            {m.path}
            {m.condition ? <span className="font-sans opacity-80"> — {m.condition}</span> : null}
          </li>
        ))}
      </ul>
      {artifact?.undo ? <div className="mt-1.5 font-sans">Undo: {artifact.undo}</div> : null}
    </div>
  );
}

export function StepBody({ step }: { step: StepEntry }) {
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
          <MutatesWarning artifact={step.artifact} />
        </div>
      );
    case 'archive':
      return (
        <div className="text-[0.88em]">
          <div className="text-fg">{step.artifact?.name}</div>
          <a href={step.artifact?.originUrl} className="text-info underline">{step.artifact?.originUrl}</a>
          {/* Shown for the same reason as on `artifact`: the user can verify what was downloaded.
              Loadkit checks this hash itself before a single byte is extracted, but printing it
              lets someone who applies the step by hand do the same. */}
          <div className="mt-1 font-mono text-[0.78em] text-muted">sha256: {step.artifact?.sha256}</div>
          <div className="text-[0.78em] text-muted">
            extracted into {step.artifactDest && step.artifactDest !== '.' ? step.artifactDest : 'the game folder'}
          </div>
          <MutatesWarning artifact={step.artifact} />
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
            <p className={`mt-1.5 rounded-sm2 border border-danger bg-surface/60 p-2.5 text-[0.8em] text-danger`}>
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
          {step.prefixExecWorkingDir ? <div className="text-[0.78em] text-muted">in: {typeof step.prefixExecWorkingDir === 'object' ? `Unresolved instruction: ${step.prefixExecWorkingDir.text}` : step.prefixExecWorkingDir}</div> : null}
          <div className={`mt-1.5 text-[0.8em] text-danger`}>Runs inside the game&apos;s Proton prefix, not on the host system.</div>
          <MutatesWarning artifact={step.prefixExecArtifact} />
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
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ onEnterPress: onPress, onFocus: centerOnFocus });
  return (
    <button ref={ref} onClick={onPress}
      className={`focus-ring mt-8 rounded-sm2 border border-line-strong bg-surface px-5 py-2.5 font-display text-[0.82em]
        font-semibold uppercase tracking-wide text-fg transition-colors hover:bg-surface-2 ${focused ? 'is-focused' : ''}`}>
      Back
    </button>
  );
}

const APPLY_FOCUS_KEY = 'recipe-apply';
const CONFIRM_FOCUS_KEY = 'recipe-apply-confirm';
const CANCEL_FOCUS_KEY = 'recipe-apply-cancel';
const REVERT_FOCUS_KEY = 'recipe-revert';

/** Header line reflecting `recipeApplyStatus` — not-applied / applied / updated-upstream. Text,
 *  not just a color chip: this is read by a screen reader too, and the three states need to be
 *  distinguishable in a bug report screenshot without relying on hue alone. */
function ApplyStatusLine({ status, recipe }: { status: RecipeApplyStatus | null; recipe: RecipeEntry }) {
  if (!status) {
    return <p className="mt-3 text-[0.8em] text-muted-2" data-testid="recipe-apply-status">Checking whether this is already applied…</p>;
  }
  const line = (tone: ReturnType<typeof applyStatusTone>, label: string, note?: string) => (
    <div className="mt-3" data-testid="recipe-apply-status">
      <StatusChip tone={tone}>{label}</StatusChip>
      {note ? <p className="mt-1.5 text-[0.8em] text-muted" data-testid="recipe-apply-note">{note}</p> : null}
    </div>
  );
  if (status.applied && status.updatedUpstream) return line('warn', 'Update available', 'This fix was updated — re-apply');
  if (status.applied) return line(applyStatusTone('installed'), 'Installed');
  if (status.removedSinceApplied) return line(applyStatusTone('removed-since-applied'), 'Removed since applied');
  if (status.installState === 'partial') return line(applyStatusTone('partly-installed'), 'Partly installed');
  if (status.installState === 'finishing') return line(applyStatusTone('finishing'), 'Finishing', needsPress(recipe, status)
    ? 'The game created its settings. Press Apply to finish.'
    : 'Finishing a fix you applied — the game created its settings.');
  if (status.installState === 'waiting-first-launch') return line(applyStatusTone('waiting-first-launch'), 'Waiting for first launch', needsPress(recipe, status)
    ? 'Launch the game once so it creates its settings, then press Apply to finish.'
    : 'Launch the game once so it creates its settings, then this will finish.');
  if (status.installState === 'unknown') return line(applyStatusTone('unknown'), 'Install state unknown');
  return line(applyStatusTone('not-installed'), 'Not installed');
}

function ApplyButton({ label, onPress }: { label: string; onPress: () => void }) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ focusKey: APPLY_FOCUS_KEY, onEnterPress: onPress, onFocus: centerOnFocus });
  return (
    <button ref={ref} onClick={onPress} data-focusable="true" data-testid="recipe-apply-button"
      className={`focus-ring rounded-sm2 border border-accent bg-surface px-5 py-2.5 font-display text-[0.82em]
        font-semibold uppercase tracking-wide text-accent transition-colors hover:bg-surface-2 ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

function RevertButton({ onPress }: { onPress: () => void }) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ focusKey: REVERT_FOCUS_KEY, onEnterPress: onPress, onFocus: centerOnFocus });
  return (
    <button ref={ref} onClick={onPress} data-focusable="true" data-testid="recipe-revert-button"
      className={`focus-ring rounded-sm2 border border-line-strong bg-surface px-5 py-2.5 font-display text-[0.82em]
        font-semibold uppercase tracking-wide text-fg transition-colors hover:bg-surface-2 ${focused ? 'is-focused' : ''}`}>
      Revert
    </button>
  );
}

function ConfirmButton({ onPress }: { onPress: () => void }) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ focusKey: CONFIRM_FOCUS_KEY, onEnterPress: onPress, onFocus: centerOnFocus });
  return (
    <button ref={ref} onClick={onPress} data-focusable="true" data-testid="recipe-apply-confirm"
      className={`focus-ring rounded-sm2 border border-accent bg-accent px-4 py-2 font-display text-[0.78em]
        font-semibold uppercase tracking-wide text-accent-ink transition-colors hover:brightness-110 ${focused ? 'is-focused' : ''}`}>
      Confirm
    </button>
  );
}

function CancelButton({ onPress }: { onPress: () => void }) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({ focusKey: CANCEL_FOCUS_KEY, onEnterPress: onPress, onFocus: centerOnFocus });
  return (
    <button ref={ref} onClick={onPress} data-focusable="true" data-testid="recipe-apply-cancel"
      className={`focus-ring rounded-sm2 border border-line bg-surface px-4 py-2 font-display text-[0.78em]
        font-medium text-muted transition-colors hover:bg-surface-2 ${focused ? 'is-focused' : ''}`}>
      Cancel
    </button>
  );
}

/** The inline "here's what applying will do" panel, opened by ApplyButton. No modal pattern
 *  exists in this codebase (see AddGameRow in Games.tsx) — this is a plain inline block, same
 *  idiom, so it stays reachable by the same focus tree instead of a separate layer. */
function ApplyPreviewPanel({
  plan, onConfirm, onCancel,
}: { plan: PlanRecipeApplyResult; onConfirm: () => void; onCancel: () => void }) {
  // Move focus onto the panel's primary control the instant it mounts — same stranded-focus fix
  // AddGameRow/RecipeChoice already use elsewhere in this app: the button that opened this panel
  // (Apply) is about to disappear from the tree, so focus must be explicitly re-targeted.
  useEffect(() => { setFocus(plan.refused.length > 0 ? CANCEL_FOCUS_KEY : CONFIRM_FOCUS_KEY); }, [plan]);

  if (plan.refused.length > 0) {
    return (
      <section className={`mt-4 rounded-tile border border-danger bg-surface/60 p-4`}>
        <h2 className={`font-display text-[0.8em] font-semibold uppercase tracking-wider text-danger`}>
          This fix can&apos;t be applied automatically
        </h2>
        <ul className="mt-2 space-y-1 text-[0.82em]">
          {plan.refused.map((r, i) => <li key={i} className="text-danger">{r.reason}</li>)}
        </ul>
        <div className="mt-3">
          <CancelButton onPress={onCancel} />
        </div>
      </section>
    );
  }

  return (
    <section className="mt-4 rounded-tile border border-line-strong bg-surface/60 p-4">
      <h2 className="font-display text-[0.8em] font-semibold uppercase tracking-wider text-muted">
        Applying this fix will
      </h2>
      {plan.planned.length > 0 ? (
        <ul className="mt-2 space-y-1 text-[0.85em] text-fg">
          {plan.planned.map((change, i) => <li key={i}>{change.summary}</li>)}
        </ul>
      ) : (
        <p className="mt-2 text-[0.82em] text-muted">Nothing here can be applied automatically.</p>
      )}
      {plan.manual.length > 0 && (
        <>
          <h2 className="mt-3 font-display text-[0.8em] font-semibold uppercase tracking-wider text-muted">
            You&apos;ll still do these yourself
          </h2>
          <ul className="mt-2 space-y-1 text-[0.85em] text-muted">
            {plan.manual.map((m, i) => (
              <li key={i}>Step {m.stepIndex + 1}: {m.reason}</li>
            ))}
          </ul>
        </>
      )}
      <div className="mt-4 flex gap-2">
        <ConfirmButton onPress={onConfirm} />
        <CancelButton onPress={onCancel} />
      </div>
    </section>
  );
}

/** Small inline tag next to an automated step's body once it's been applied — the manual
 *  checklist below already has its own `StepToggle`; this is the equivalent signal for a
 *  config-edit/artifact step, which has no toggle of its own (the apply engine did it, not the
 *  user ticking a box). */
function AppliedTag() {
  return (
    <span className="mt-1 inline-block rounded-sm2 border border-accent bg-surface px-1.5 py-0.5 text-[0.68em]
      font-semibold uppercase tracking-wide text-accent">
      Applied
    </span>
  );
}

export function RecipeView({ recipe, installDir, gameKey, onBack }: {
  recipe: RecipeEntry; installDir: string; gameKey: string; onBack: () => void;
}) {
  const [done, setDone] = useState<Set<number>>(() => readDoneSteps(recipe.id));
  const toggle = (i: number) =>
    setDone((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i); else next.add(i);
      writeDoneSteps(recipe.id, next);
      return next;
    });

  // `status` drives the header (Step 1). `plan` is the apply engine's preview of THIS recipe
  // against THIS install — fetched eagerly on mount (not only on an Apply click) so the screen
  // already knows whether to offer Apply at all: a `refused` plan must never present a button
  // that's guaranteed to fail, and re-running planRecipeApply is free (it's a pure planner, no
  // disk writes — see main/apply/index.ts's planRecipe doc comment).
  const [status, setStatus] = useState<RecipeApplyStatus | null>(null);
  const [plan, setPlan] = useState<PlanRecipeApplyResult | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [reverting, setReverting] = useState(false);
  const [applyResult, setApplyResult] = useState<ApplyRecipeResult | null>(null);

  const refreshStatus = () => {
    window.loadkit.recipeApplyStatus({ recipe, gameKey, installDir }).then(setStatus).catch(() => setStatus({ applied: false, canRevert: false, installState: 'unknown', removedSinceApplied: false, updatedUpstream: false, automatable: false }));
  };
  const refreshPlan = () => {
    window.loadkit.planRecipeApply({ recipe, installDir, gameKey })
      .then(setPlan)
      // A failed plan degrades to "nothing automatable" rather than crashing the screen — the
      // read-only checklist below still works regardless.
      .catch(() => setPlan({ planned: [], manual: [], refused: [] }));
  };
  useEffect(() => { refreshStatus(); refreshPlan(); }, [recipe.id, gameKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleApplyPress = () => {
    setApplyResult(null);
    setPlanning(true);
    window.loadkit.planRecipeApply({ recipe, installDir, gameKey })
      .then((p) => { setPlan(p); setPreviewOpen(true); })
      .catch(() => { setPlan({ planned: [], manual: [], refused: [] }); setPreviewOpen(true); })
      .finally(() => setPlanning(false));
  };

  const handleConfirm = () => {
    setApplying(true);
    window.loadkit.applyRecipe({ recipe, installDir, gameKey })
      .then((result) => {
        setApplyResult(result);
        setPreviewOpen(false);
        if (result.ok) { refreshStatus(); refreshPlan(); }
      })
      // applyRecipe's own contract resolves {ok:false} on failure rather than throwing, but
      // guard anyway — a rejected promise here must still degrade quietly, not crash the screen.
      .catch(() => { setApplyResult({ ok: false, reason: 'Something went wrong applying this fix.' }); setPreviewOpen(false); })
      .finally(() => {
        setApplying(false);
        setFocus(APPLY_FOCUS_KEY);
      });
  };

  const handleCancel = () => {
    setPreviewOpen(false);
    setFocus(APPLY_FOCUS_KEY);
  };

  const handleRevert = () => {
    setReverting(true);
    window.loadkit.revertRecipe(recipe.id, gameKey)
      .then((result) => { if (result.ok) suppressAutoApply(gameKey, recipe.id); refreshStatus(); refreshPlan(); })
      .catch(() => {})
      .finally(() => setReverting(false));
  };

  // Which step indices the apply engine has actually written to disk, for the "Applied" tag next
  // to a config-edit/artifact step's body. Sourced from `plan.planned` (the same preview used for
  // the confirm dialog) rather than a separate per-step status call — the backend's
  // `recipeApplyStatus` only returns a recipe-level applied/updatedUpstream pair (see its doc
  // comment: the journal doesn't track per-step state), so this is the best available signal, and
  // it's only trusted when `status.applied` AND the recipe hasn't drifted upstream since.
  const appliedStepIndexes =
    status?.applied && !status.updatedUpstream && plan ? new Set(plan.planned.map((c) => c.stepIndex)) : new Set<number>();

  // A FocusProvider value that was never registered via useFocusable is a dead focus key:
  // smartNavigate looks it up in focusableComponents, finds nothing, and every D-pad/Enter
  // press silently no-ops (only the global Escape/B listener still works). Matches
  // Detail.tsx:40-43 / Settings.tsx:70-73 — a real root, tracked children, focused on mount.
  const { ref, focusKey } = useFocusable({
    focusKey: 'recipe-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
  });
  useEffect(() => { setFocus(focusKey); }, [focusKey]);

  return (
    <FocusProvider value={focusKey}>
      <Screen ref={ref} width="reading" className="max-w-2xl">
        <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">{recipe.title}</h1>
        <p className="mt-2 text-[0.9em] text-muted">{recipe.problem}</p>
        <TrustNote recipe={recipe} />

        {/* One-tap apply/revert (Task 6). Sits right under the header, above prerequisites — the
            same "you need this before you can even try" ordering as everything below it: know
            whether this is already applied, and be able to act on it, before reading anything
            else. `plan === null` means the mount-time planRecipeApply hasn't resolved yet — the
            button waits for it rather than showing something that might have to be replaced by a
            refusal a moment later. */}
        <ApplyStatusLine status={status} recipe={recipe} />
        {plan && (
          <div className="mt-2 flex flex-wrap gap-2">
            {plan.refused.length === 0 && !previewOpen && (
              <ApplyButton
                label={status?.applied && status.updatedUpstream ? 'Re-apply' : status?.applied ? 'Apply again' : 'Apply'}
                onPress={handleApplyPress}
              />
            )}
            {(status?.canRevert ?? status?.applied) && !previewOpen && <RevertButton onPress={handleRevert} />}
          </div>
        )}
        {planning && <p className="mt-2 text-[0.78em] text-muted-2">Checking what this fix needs…</p>}
        {applying && <p className="mt-2 text-[0.78em] text-muted-2">Applying…</p>}
        {reverting && <p className="mt-2 text-[0.78em] text-muted-2">Reverting…</p>}
        {previewOpen && plan && <ApplyPreviewPanel plan={plan} onConfirm={handleConfirm} onCancel={handleCancel} />}
        {applyResult && (
          <p className={`mt-2 text-[0.82em] ${applyResult.ok ? 'text-accent' : 'text-danger'}`} data-testid="recipe-apply-result">
            {applyResult.ok
              ? (applyResult.waitingReason && applyResult.appliedCount === 0
                ? applyResult.waitingReason
                : `${applyResult.appliedCount} applied, ${applyResult.manualCount} for you`)
              : applyResult.reason}
          </p>
        )}
        {/* Plan came back refused (e.g. an unresolvable path) but this recipe was never applied —
            explain why Apply isn't offered, same visual weight as the unverified-recipe warning
            below, since it's the same kind of "don't proceed blind" information. */}
        {plan && plan.refused.length > 0 && !status?.applied && !previewOpen && (
          <p className={`mt-2 rounded-sm2 border border-danger bg-surface/60 p-3 text-[0.85em] text-danger`}>
            This fix can&apos;t be applied automatically: {plan.refused.map((r) => r.reason).join('; ')}
          </p>
        )}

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
        {recipe.verifiedOn.length === 0 && recipe.trust !== 'unverified' ? (
          <p className={`mt-4 rounded-sm2 border border-danger bg-surface/60 p-3 text-[0.85em] text-danger`}>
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
                {(step.kind === 'config-edit' || step.kind === 'artifact') && appliedStepIndexes.has(i) && (
                  <div className="mt-1.5"><AppliedTag /></div>
                )}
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

        {recipe.trust === 'unverified' ? <SendDraft recipeId={recipe.id} /> : null}

        <BackButton onPress={onBack} />
      </Screen>
    </FocusProvider>
  );
}
