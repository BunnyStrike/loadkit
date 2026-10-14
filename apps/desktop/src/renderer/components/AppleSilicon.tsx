import { appleSiliconRecords, recentAppleSilicon } from '../../shared/apple-silicon';
const labels = { native: 'Works natively', rosetta: 'Works with Rosetta', runner: 'Works with a runner', 'not-working': 'Does not work', 'not-tested': 'Not tested' };
export function AppleSilicon({ records, store, recipes = [] }: { records: unknown; store: string; recipes?: { id: string; title: string }[] }) {
  const rows = appleSiliconRecords(records, store);
  return <section className="mt-5 rounded-xl border border-line bg-surface/60 p-4" aria-label="Loadkit Apple Silicon compatibility">
    <h2 className="font-display text-[1.15em] font-semibold">Apple Silicon compatibility</h2>
    <p className="mt-1 text-[0.8em] text-muted">Loadkit records for this store edition. Results apply to the configurations below.</p>
    {!rows.length && <p className="mt-3 text-muted">Not tested by Loadkit yet. Store Mac availability is a separate signal.</p>}
    {rows.map((row, index) => <div key={index} className="mt-4 border-t border-line pt-3">
      <p className="font-semibold">{labels[row.result]}{row.runner ? ` - ${row.runner}` : ''}</p>
      <p className="text-[0.85em] text-muted">{row.evidence === 'verified' ? 'Verified by Loadkit' : 'Reported'} · {row.checkedOn.slice(0, 10)}{!recentAppleSilicon(row) ? ' · Needs rechecking' : ''}</p>
      <p className="mt-1 text-[0.85em] text-muted">{row.chip} · macOS {row.macosVersion} · Game {row.gameVersion}</p>
      <p className="mt-2 whitespace-pre-wrap">{row.notes}</p>
      {row.recipeSlug && <p className="mt-1 text-[0.85em] text-muted">{recipes.some(recipe => recipe.id === row.recipeSlug) ? `Required fix: ${recipes.find(recipe => recipe.id === row.recipeSlug)?.title}. Check this game’s Fixes & mods tab.` : 'Required fix is not available in this catalog. Follow the evidence notes before installing.'}</p>}
      <p className="mt-1 break-all text-[0.75em] text-muted">Evidence: {row.sourceUrl}</p>
    </div>)}
  </section>;
}
