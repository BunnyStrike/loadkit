import { useEffect, useState } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { GameCatalogStatus, GameEntry, ReadOnlyRecipe } from '@shared/types';
import { ReadOnlyCatalogStep } from './ReadOnlyCatalogStep';
import { unavailableCatalogStatus } from '../lib/unavailable-catalog';

export function CatalogNotice({ status }: { status: GameCatalogStatus }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  const [downgradedObservation, setDowngradedObservation] = useState<GameCatalogStatus | null>(null);
  const inWindow = status.expiresAt !== null && status.issuedAt !== null && status.expiresAt > now && status.issuedAt <= now + 300000;
  // Conditional state adjustment records a downgrade for this observation only.
  // A later main observation can establish freshness again; clock changes cannot.
  if (downgradedObservation !== status && (!inWindow || !status.policyFresh)) {
    setDowngradedObservation(status);
  }
  const fresh = status.policyFresh && inWindow && downgradedObservation !== status;
  return <div role="status" className="my-3 rounded-sm2 border border-line p-3 text-[0.85em] text-muted">
    <p>{status.source === 'signed-cache' ? `Verified catalog · Release ${status.version}` : status.source === 'bundled-seed' ? 'Game catalog temporarily unavailable · Fixes and patches appear once Loadkit can verify it' : status.errorCode === 'checking' ? 'Checking saved catalog' : 'Catalog guidance is unavailable'}.</p>
    {status.mode === 'read-only' && <p>Read-only guidance. Loadkit cannot apply changes from this catalog.</p>}
    {status.source === 'signed-cache' && <p>{fresh ? 'Catalog policy is current.' : 'Catalog policy is out of date. Fixes may have changed or been withdrawn; Loadkit will not apply anything until it has refreshed.'}</p>}
    {status.refreshing && <p>Checking for catalog updates…</p>}
    {status.error && <p>{status.error}</p>}
  </div>;
}
export function GameCatalogNotice() {
  const [status, setStatus] = useState<GameCatalogStatus | null>(null);
  useEffect(() => {
    let active = true, revision = 0;
    const read = () => {
      const request = ++revision;
      void Promise.resolve().then(() => {
        if (!window.loadkit.getGameCatalogStatus) throw new Error('Status bridge unavailable');
        return window.loadkit.getGameCatalogStatus();
      }).then(value => { if (active && request === revision) setStatus(value); })
        .catch(() => { if (active && request === revision) setStatus(unavailableCatalogStatus()); });
    };
    const stop = window.loadkit.onGameCatalogChanged?.(read);
    read();
    return () => { active = false; revision++; stop?.(); };
  }, []);
  return status ? <CatalogNotice status={status} /> : null;
}
function Guidance({ recipe }: { recipe: ReadOnlyRecipe }) {
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen(value => !value);
  const { ref, focused } = useFocusable({ focusKey: `readonly-recipe::${recipe.id}`, onEnterPress: toggle });
  return <li className="rounded-sm2 border border-line p-3">
    <button ref={ref} data-focusable="true" aria-expanded={open} onClick={toggle}
      className={`focus-ring w-full text-left font-semibold text-fg ${focused ? 'is-focused' : ''}`}>
      {recipe.title} · {recipe.category}{recipe.riskClass === 'drm-adjacent' ? ' · DRM' : ''}
    </button>
    {recipe.problem && <p className="mt-1 text-muted">{recipe.problem}</p>}
    {open && <div className="mt-3 space-y-3">
      <p className="text-muted">Documented devices: {recipe.appliesTo.join(', ')}. Check the exact game build and runner in the evidence before following these instructions.</p>
      {recipe.introText && <p className="whitespace-pre-wrap">{recipe.introText}</p>}
      {recipe.prerequisitesText && <p className="whitespace-pre-wrap"><strong>Before you start: </strong>{recipe.prerequisitesText}</p>}
      {recipe.caveatsText && <p className="whitespace-pre-wrap"><strong>Limitations: </strong>{recipe.caveatsText}</p>}
      <ol className="list-decimal space-y-3 pl-5">{recipe.steps.map((step, i) => <li key={i}><ReadOnlyCatalogStep step={step} downloads={recipe.downloads} />{step.note && <p>{step.note}</p>}</li>)}</ol>
      {recipe.provenance.length > 0 && <ul>{recipe.provenance.map((source, i) => <li key={i}><span>{source.title ? `${source.title}: ` : ''}{source.url}</span> — {source.supports}</li>)}</ul>}
      {recipe.verifiedOn.map((row, i) => <p key={i} className="text-muted">{row.deviceClass} · {row.date}{row.versions ? ` · ${row.versions}` : ''}: {row.observed}</p>)}
    </div>}
  </li>;
}
export function ReadOnlyCatalogDetails({ catalog, status }: { catalog?: GameEntry['readOnlyCatalog']; status?: GameCatalogStatus }) {
  if (!catalog) return status ? <CatalogNotice status={status} /> : null;
  return <section className="mt-5" aria-label="Read-only catalog guidance">
    <CatalogNotice status={catalog} />
    {catalog.recipes.length ? <ul className="space-y-3">{catalog.recipes.map(recipe => <Guidance key={recipe.id} recipe={recipe} />)}</ul>
      : catalog.source !== 'unavailable' ? <p className="text-muted">No read-only guidance is available for this game in the saved catalog.</p> : null}
  </section>;
}
