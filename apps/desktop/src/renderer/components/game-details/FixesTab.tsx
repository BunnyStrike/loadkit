import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { RecipeApplyStatus, RecipeEntry, LibraryGame } from '@shared/types';
import { StatusChip } from '@novalite/rig-ui';
import { useFocusScroll } from '../../lib/useFocusScroll';
import { GameStateChip, applyStatusTone } from '../GameStateChip';
import { ReadOnlyCatalogDetails } from '../ReadOnlyCatalog';
import { TrustBadge } from '../RecipeTrust';
import { needsPress } from '../../lib/prelaunch';
import { RecipeRecovery } from '../RecipeRecovery';

export type RecipeCtx = { installDir: string; gameKey: string };

/** Which section a category belongs to. `fix` and `patch` share one — from a user's point of
 *  view "something that makes the game work properly" is one idea, and splitting it three ways
 *  would make a two-recipe game look like a filing cabinet. `mod` is genuinely different: it
 *  changes the game rather than repairing it. */
export function sectionFor(category: string): 'fixes' | 'mods' | 'unknown' {
  if (category === 'fix' || category === 'patch') return 'fixes';
  if (category === 'mod') return 'mods';
  return 'unknown';
}

export function Badge({ children, tone = 'muted' }: { children: React.ReactNode; tone?: 'muted' | 'warn' }) {
  const cls =
    tone === 'warn' ? 'text-warn border-warn' : 'text-muted border-line';
  return (
    <span className={`rounded-sm2 border px-1.5 py-0.5 text-[0.7em] uppercase tracking-wide ${cls}`}>
      {children}
    </span>
  );
}

/** A recipe whose category this build does not know. It must still RENDER — silently dropping
 *  it leaves someone believing they have seen everything that applies to their game, which is
 *  the same reasoning KNOWN_STEP_KINDS already encodes for steps. It is deliberately NOT
 *  openable: this build cannot be trusted to render a category it has never heard of. */
function UnknownCategoryRow({ recipe }: { recipe: RecipeEntry }) {
  return (
    <li className={`rounded-sm2 border border-danger p-2.5 text-[0.85em] text-danger`}>
      <div className="font-semibold">{recipe.title}</div>
      <div className="mt-0.5">This needs a newer version of Loadkit ({recipe.category}).</div>
    </li>
  );
}

export const recipeRowFocusKey = (recipeId: string): string => `game-details::recipe::${recipeId}`;

function RecipeRow({
  recipe, ctx, onOpenRecipe, applied,
}: {
  recipe: RecipeEntry; ctx: RecipeCtx;
  onOpenRecipe: (recipe: RecipeEntry, ctx: RecipeCtx) => void;
  applied?: RecipeApplyStatus;
}) {
  const centerOnFocus = useFocusScroll();
  // An earlier version passed `autoRestoreFocus: autoFocus` here believing it meant "focus me
  // on mount". It does not (it is Norigin's unmount-restore-to-parent switch), which is one of
  // the reasons nothing on this screen was ever focused. Mount focus is the screen's job below.
  const { ref, focused } = useFocusable({
    focusKey: recipeRowFocusKey(recipe.id),
    onEnterPress: () => onOpenRecipe(recipe, ctx),
    onFocus: centerOnFocus,
  });

  return (
    <li>
      <button
        ref={ref as React.RefObject<HTMLButtonElement>}
        type="button"
        data-focusable="true"
        onClick={() => onOpenRecipe(recipe, ctx)}
        className={`focus-ring w-full rounded-sm2 border p-2.5 text-left transition
          ${focused ? 'border-info bg-surface-2 is-focused' : 'border-line bg-surface'}`}
      >
        <div className="flex items-baseline gap-2">
          <span className="font-display text-[0.95em] font-semibold text-fg">{recipe.title}</span>
          <TrustBadge recipe={recipe} />
          <Badge>{recipe.category}</Badge>
          {/* The risk badge is not decoration: a user is about to be shown a tool that works
              around a copy-protection mechanism, and that should be legible before they open
              it, not after. */}
          {recipe.riskClass === 'drm-adjacent' ? <Badge tone="warn">DRM</Badge> : null}
          {applied?.installState === 'installed' ? <GameStateChip state="installed">Installed</GameStateChip> : null}
          {applied?.removedSinceApplied ? <GameStateChip state="removed-since-applied">Removed since applied</GameStateChip> : null}
          {applied?.installState === 'finishing' ? <GameStateChip state="finishing-fix">{needsPress(recipe, applied) ? 'Press Apply to finish' : 'Finishing a fix you applied'}</GameStateChip> : null}
          {!applied?.removedSinceApplied && applied?.installState === 'partial' ? <GameStateChip state="partly-installed">Partly installed</GameStateChip> : null}
          {applied?.installState === 'waiting-first-launch' ? <GameStateChip state="waiting-first-launch">Waiting for first launch</GameStateChip> : null}
          {applied?.installState === 'not-installed' && !applied.removedSinceApplied ? <StatusChip tone={applyStatusTone('not-installed')}>Not installed</StatusChip> : null}
        </div>
        {/* A patch or mod has no `problem` — it is absent, not empty, so nothing renders. */}
        {recipe.problem ? (
          <div className="mt-1 text-[0.82em] text-muted">{recipe.problem}</div>
        ) : null}
        {applied?.updatedUpstream ? (
          <div className={`mt-1 text-[0.78em] text-warn`}>Updated since you applied it.</div>
        ) : null}
      </button>
    </li>
  );
}

export function Section({
  title, recipes, ctx, onOpenRecipe, status,
}: {
  title: string; recipes: RecipeEntry[]; ctx: RecipeCtx;
  onOpenRecipe: (recipe: RecipeEntry, ctx: RecipeCtx) => void;
  status: Record<string, RecipeApplyStatus>;
}) {
  if (recipes.length === 0) return null;
  return (
    <section className="mt-5">
      <h2 className="font-display text-[0.8em] uppercase tracking-wide text-muted-2">{title}</h2>
      <ul className="mt-2 space-y-1.5">
        {recipes.map((recipe) => (
          <RecipeRow key={recipe.id} recipe={recipe} ctx={ctx} onOpenRecipe={onOpenRecipe}
            applied={status[recipe.id]} />
        ))}
      </ul>
    </section>
  );
}

/** The Fixes tab: today's fixes / patches / mods lists, unchanged. Existing `mod` recipes stay
 *  in their own "Mods" section here until the Mods tab takes them over. */
export function FixesTab({ entry, recipes: shown, ctx, onOpenRecipe, status, emptyMessage }: {
  entry: LibraryGame; ctx: RecipeCtx;
  /** The recipes to list. Defaults to every recipe that applies; the game page narrows it when the Mods tab owns the mods. */
  recipes?: RecipeEntry[];
  onOpenRecipe: (recipe: RecipeEntry, ctx: RecipeCtx) => void;
  status: Record<string, RecipeApplyStatus>;
  /** Shown when the game has no recipes at all and the catalog has settled. */
  emptyMessage?: string;
}) {
  const recipes = shown ?? entry.applicableRecipes;
  const fixes = recipes.filter((r) => sectionFor(r.category) === 'fixes');
  const mods = recipes.filter((r) => sectionFor(r.category) === 'mods');
  const unknown = recipes.filter((r) => sectionFor(r.category) === 'unknown');
  return (
    <>
      <ReadOnlyCatalogDetails catalog={entry.game?.readOnlyCatalog} status={entry.catalogStatus} />
      {entry.installed.store !== 'manual' && <RecipeRecovery key={ctx.gameKey} gameKey={ctx.gameKey} />}
      <Section title="Fixes and patches" recipes={fixes} ctx={ctx} onOpenRecipe={onOpenRecipe} status={status} />
      <Section title="Mods" recipes={mods} ctx={ctx} onOpenRecipe={onOpenRecipe} status={status} />

      {unknown.length > 0 ? (
        <section className="mt-5">
          <h2 className="font-display text-[0.8em] uppercase tracking-wide text-muted-2">Not supported by this version</h2>
          <ul className="mt-2 space-y-1.5">
            {unknown.map((r) => <UnknownCategoryRow key={r.id} recipe={r} />)}
          </ul>
        </section>
      ) : null}

      {/* Zero recipes is a NORMAL state, not an error or a blank panel. */}
      {emptyMessage ? <p className="mt-6 text-[0.88em] text-muted">{emptyMessage}</p> : null}
    </>
  );
}
