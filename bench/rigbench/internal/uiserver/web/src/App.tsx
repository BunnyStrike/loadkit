import { useEffect, useState } from 'react';
import { Results } from './screens/Results';
import { Score } from './screens/Score';
import { Devices } from './screens/Devices';
import { NewRun } from './screens/NewRun';
import { LiveRun } from './screens/LiveRun';
import { EmptyState } from './components/States';

// A minimal hash-based switch, not a router dependency: five screens do not
// justify pulling in react-router, and '#results' / '#score' etc. are
// perfectly good, bookmarkable, back-button-friendly URLs on their own.
//
// `live` is special-cased below rather than listed here: its screen takes a
// runID prop threaded through from the hash (`#live/<runID>`), which the
// other four screens don't need.
const TABS = { results: Results, score: Score, devices: Devices, newrun: NewRun } as const;
/** What each tab is called on screen. The hash keys stay as they were: links and bookmarks use them. */
const TAB_LABEL: Record<keyof typeof TABS | 'live', string> = {
  results: 'Results', score: 'Score', devices: 'Devices', newrun: 'New run', live: 'Live run',
};
type Tab = keyof typeof TABS | 'live';

export function App() {
  const [tab, setTab] = useState<Tab>('results');
  const [liveRunID, setLiveRunID] = useState('');
  useEffect(() => {
    const sync = () => {
      const h = window.location.hash.replace('#', '');
      if (h === 'live' || h.startsWith('live/')) {
        // '#live/<runID>' is what NewRun's launch link and any external
        // deep link produce; the id is everything after the slash. NewRun
        // encodes it with encodeURIComponent before putting it in the hash,
        // so it must be decoded symmetrically here - otherwise a run id
        // containing an escapable character (e.g. a literal '/' or '%')
        // would be handed to LiveRun still percent-encoded, which re-encodes
        // it again when building the SSE URL and silently 404s.
        //
        // decodeURIComponent throws URIError on a malformed percent-escape
        // (e.g. a hand-typed '#live/50%zz'), and this runs synchronously
        // inside a useEffect with no ErrorBoundary anywhere in the app - an
        // uncaught throw here would blank the ENTIRE console (nav bar and
        // all), not just this screen. A bad hash is exactly the kind of
        // external input this component cannot trust, so it gets the same
        // try/catch-and-degrade treatment LiveRun already gives a malformed
        // SSE frame: fall back to the raw (still-escaped) slice rather than
        // taking the whole app down over one mistyped character.
        const rawID = h.startsWith('live/') ? h.slice('live/'.length) : '';
        let liveID = rawID;
        try {
          liveID = rawID ? decodeURIComponent(rawID) : '';
        } catch {
          // Fall through with the raw, undecoded id. Worst case LiveRun
          // builds a URL that 404s and shows an error state - a contained
          // failure, not a blank app.
        }
        setLiveRunID(liveID);
        setTab('live');
        return;
      }
      // hasOwnProperty, NOT `in`. The `in` operator walks the prototype
      // chain, so '#constructor', '#__proto__', '#valueOf' and
      // '#hasOwnProperty' all satisfy `h in TABS` even though TABS defines
      // none of them. `TABS[tab]` then yields Object / Object.prototype / a
      // built-in function, React throws "type is invalid" while rendering it
      // as a component, and - with no ErrorBoundary anywhere in this app
      // (main.tsx renders <App/> directly) - the WHOLE console goes blank,
      // nav bar and all five tabs, over one mistyped or hostile URL fragment.
      //
      // This is the same failure class the decodeURIComponent guard above
      // already closes, arriving through a second path from the same
      // untrusted source (window.location.hash, which any page can set on us
      // via a link). An own-property check is the whole fix: an unrecognized
      // hash now falls through and leaves the current tab alone, exactly as
      // '#not-a-real-tab' already did.
      if (Object.prototype.hasOwnProperty.call(TABS, h)) setTab(h as keyof typeof TABS);
    };
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  return (
    <div className="mx-auto max-w-5xl px-6 pb-10">
      <header className="mb-8 flex flex-wrap items-center gap-x-8 gap-y-2 border-b border-line">
        <span className="py-4 font-display text-lg font-bold tracking-[0.08em] [font-stretch:125%]">
          RIG<span className="text-accent">BENCH</span>
          <span className="ml-2 font-mono text-[0.65rem] font-medium tracking-[0.14em] text-muted">CONSOLE</span>
        </span>
        <nav aria-label="Console" className="flex gap-1 text-sm">
          {([...Object.keys(TABS), 'live'] as (keyof typeof TAB_LABEL)[]).map((k) => (
            <a key={k} href={`#${k}`} aria-current={k === tab ? 'page' : undefined}
              className={`relative px-3 py-4 no-underline ${k === tab ? 'font-semibold text-fg' : 'text-muted hover:text-fg'}`}>
              {TAB_LABEL[k]}
              {k === tab ? <span aria-hidden="true" className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-accent" /> : null}
            </a>
          ))}
        </nav>
      </header>
      {tab === 'live'
        ? (liveRunID
            ? <LiveRun runID={liveRunID} />
            : <EmptyState message="No run selected. Launch a run from New Run, or visit #live/<run id>." />)
        : (() => { const Screen = TABS[tab]; return <Screen />; })()}
    </div>
  );
}

// main.tsx imports the default export; kept alongside the named export above
// so this file satisfies both that existing entry point and the naming this
// task's screens/tests use when they reach for `App` directly.
export default App;
