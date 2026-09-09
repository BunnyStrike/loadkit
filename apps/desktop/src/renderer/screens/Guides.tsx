import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { GuideEntry, GuidesResult } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { useFocusScroll } from '../lib/useFocusScroll';
import { useHoverFocus } from '../lib/useHoverFocus';
import { Screen } from '../components/Screen';
import { parseMarkdown, parseInline, type MdSpan } from '../lib/markdown';

const ROOT_KEY = 'guides-root';

function Inline({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((s: MdSpan, i) => {
        if (s.kind === 'code') {
          return <code key={i} className="rounded-sm2 bg-surface-2 px-1.5 py-0.5 font-mono text-[0.9em]">{s.text}</code>;
        }
        if (s.kind === 'strong') return <strong key={i} className="font-semibold text-fg">{s.text}</strong>;
        // Rendered as plain text, NOT an anchor. This is an Electron window with no browser
        // chrome: an in-app navigation would strand the user on a web page with no way back, and
        // opening the system browser from arbitrary authored content is a bigger decision than a
        // guide link is worth. Showing the URL lets them type it; that is the honest option.
        if (s.kind === 'link') return <span key={i} className="text-info underline-offset-2">{s.text} ({s.href})</span>;
        return <span key={i}>{s.text}</span>;
      })}
    </>
  );
}

/** The guide body. Type sizes are `em`-relative so the whole thing scales with `--font-base`,
 *  which is what makes it legible from a couch when the shell resolves to `tv` density. */
function GuideBody({ body }: { body: string }) {
  return (
    <div className="mt-5 space-y-4">
      {parseMarkdown(body).map((b, i) => {
        if (b.kind === 'heading') {
          const size = b.level === 1 ? 'text-[1.5em]' : b.level === 2 ? 'text-[1.25em]' : 'text-[1.05em]';
          return <h2 key={i} className={`font-display font-semibold text-fg ${size}`}>{b.text}</h2>;
        }
        if (b.kind === 'code') {
          return (
            <pre key={i} className="overflow-x-auto rounded-sm2 border border-line bg-surface-2 p-3 font-mono text-[0.85em] text-fg">
              {b.text}
            </pre>
          );
        }
        if (b.kind === 'list') {
          const Tag = b.ordered ? 'ol' : 'ul';
          return (
            <Tag key={i} className={`space-y-1.5 pl-6 ${b.ordered ? 'list-decimal' : 'list-disc'} text-[0.95em] leading-relaxed text-muted`}>
              {b.items.map((it, j) => <li key={j}><Inline text={it} /></li>)}
            </Tag>
          );
        }
        return <p key={i} className="text-[0.95em] leading-relaxed text-muted"><Inline text={b.text} /></p>;
      })}
    </div>
  );
}

function GuideRow({ guide, onOpen }: { guide: GuideEntry; onOpen: (g: GuideEntry) => void }) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused, focusKey } = useFocusable({
    focusKey: `guides::row::${guide.slug}`,
    onEnterPress: () => onOpen(guide),
    onFocus: centerOnFocus,
  });
  const onHoverFocus = useHoverFocus(focusKey);
  return (
    <button
      ref={ref as React.RefObject<HTMLButtonElement>}
      type="button"
      data-focusable="true"
      onClick={() => onOpen(guide)}
      onMouseEnter={onHoverFocus}
      className={`focus-ring block w-full rounded-tile border bg-surface p-4 text-left transition-colors
        ${focused ? 'border-line-strong is-focused' : 'border-line hover:border-line-strong'}`}
    >
      <div className="font-display text-[1.05em] font-semibold text-fg">{guide.title}</div>
      {guide.summary ? <div className="mt-1 text-[0.88em] leading-relaxed text-muted">{guide.summary}</div> : null}
    </button>
  );
}

function Action({ label, onPress, focusKey: key, tone = 'plain' }: {
  label: string; onPress: () => void; focusKey: string; tone?: 'plain' | 'quiet';
}) {
  const { ref, focused, focusKey } = useFocusable({ focusKey: key, onEnterPress: onPress });
  const onHoverFocus = useHoverFocus(focusKey);
  return (
    <button
      ref={ref as React.RefObject<HTMLButtonElement>}
      type="button"
      data-focusable="true"
      onClick={onPress}
      onMouseEnter={onHoverFocus}
      className={`focus-ring rounded-sm2 border px-4 py-2 font-display text-[0.82em] uppercase tracking-wide
        ${tone === 'quiet' ? 'border-line text-muted' : 'border-line-strong bg-surface text-fg'}
        ${focused ? 'is-focused' : ''}`}
    >
      {label}
    </button>
  );
}

/** How old the cached copy is, in words. Exported for its own test — an off-by-one here is the
 *  difference between "an hour ago" and "in an hour". */
export function staleLabel(fetchedAt: number, now: number): string {
  const mins = Math.floor((now - fetchedAt) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

/**
 * Install guides: a list, and one guide open at a time.
 *
 * Three states, and they are NOT interchangeable — LOAD-62 calls this out specifically. "The
 * fetch failed and there is nothing cached" must never render as "there are no guides", or a
 * first launch on flaky wifi silently tells the user the operator has published nothing.
 */
export function Guides({ onBack, load, now = Date.now }: {
  onBack: () => void;
  /** Injected so the screen is testable without IPC; App passes window.loadkit.getGuides. */
  load: () => Promise<GuidesResult>;
  now?: () => number;
}) {
  const [result, setResult] = useState<GuidesResult | null>(null);
  const [open, setOpen] = useState<GuideEntry | null>(null);
  const [reported, setReported] = useState<string | null>(null);
  const alive = useRef(true);

  const { ref, focusKey } = useFocusable({
    focusKey: ROOT_KEY, trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
  });

  useEffect(() => {
    alive.current = true;
    void load().then((r) => { if (alive.current) setResult(r); })
      .catch(() => { if (alive.current) setResult({ guides: [], source: 'unavailable' }); });
    return () => { alive.current = false; };
  }, [load]);

  // Focus a LEAF once there is something to land on. Focusing the root alone leaves Norigin on a
  // container and draws no selector — the "lost selector" state this app has shipped twice.
  useEffect(() => {
    if (!result) return;
    const first = result.guides[0];
    setFocus(first ? `guides::row::${first.slug}` : 'guides::back');
  }, [result, open]);

  const report = useCallback(async (guide: GuideEntry) => {
    const api = window.loadkit?.submission;
    if (!api) { setReported('Reporting is not available in this build.'); return; }
    // `null` launcher: a guide report is not about a game that came from a store, so there is no
    // launcher to name. The main process attaches the observed device context itself (see
    // main/submission/context.ts) — this screen neither gathers nor claims it.
    const res = await api.send({
      kind: 'guide-broken',
      // The slug is what makes a report actionable — it names WHICH guide, and slugs are stable
      // (Guides.ts tells the author not to rename a published one, for exactly this reason).
      body: `Guide "${guide.slug}" (${guide.title}) is reported as no longer working.`,
      // A guide report has no free-text game, no links and no reply address: it is one button,
      // not a form. The fields exist because TipDraft is shared with the tip panel; sending them
      // empty is honest, and the catalog stores them as absent.
      gameName: null,
      gameSlug: null,
      links: [],
      contact: null,
    }, null).catch(() => ({ ok: false as const, error: 'network' as const }));
    setReported(res.ok
      ? 'Thanks — that guide is flagged for review.'
      : 'Could not send that just now. Try again later.');
  }, []);

  return (
    <FocusProvider value={focusKey}>
      <Screen ref={ref} width="reading">
        {open ? (
          <>
            <h1 className="font-display text-[1.8em] font-bold leading-tight text-fg">{open.title}</h1>
            {open.summary ? <p className="mt-2 text-[0.9em] text-muted">{open.summary}</p> : null}
            <GuideBody body={open.body} />
            {reported ? <p data-testid="guides-report-result" className="mt-6 text-[0.88em] text-muted">{reported}</p> : null}
            <div className="mt-7 flex flex-wrap gap-3 pb-8">
              <Action label="Back to guides" focusKey="guides::back" onPress={() => { setOpen(null); setReported(null); }} />
              <Action label="This guide is broken" tone="quiet" focusKey="guides::report" onPress={() => void report(open)} />
            </div>
          </>
        ) : (
          <>
            <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">Guides</h1>
            <p className="mb-6 mt-2 text-[0.85em] text-muted">
              Step-by-step fixes and setups, kept up to date without updating the app.
            </p>

            {result === null ? (
              <p className="text-[0.9em] text-muted">Loading guides…</p>
            ) : result.source === 'unavailable' ? (
              // Deliberately NOT "there are no guides" — this install has never managed to fetch
              // them, which is a different fact and a different fix.
              <p data-testid="guides-unavailable" className="text-[0.9em] text-muted">
                Could not reach Loadkit to load guides, and none are saved on this device yet.
                They will appear once you are back online.
              </p>
            ) : result.guides.length === 0 ? (
              <p data-testid="guides-empty" className="text-[0.9em] text-muted">No guides have been published yet.</p>
            ) : (
              <>
                {result.source === 'cache' && result.fetchedAt !== undefined ? (
                  <p data-testid="guides-stale" className="mb-4 text-[0.82em] text-muted-2">
                    Offline — showing guides saved {staleLabel(result.fetchedAt, now())}.
                  </p>
                ) : null}
                <div className="space-y-3">
                  {result.guides.map((g) => <GuideRow key={g.slug} guide={g} onOpen={setOpen} />)}
                </div>
              </>
            )}

            <div className="mt-8 pb-8">
              <Action label="Back" focusKey="guides::back" onPress={onBack} />
            </div>
          </>
        )}
      </Screen>
    </FocusProvider>
  );
}
