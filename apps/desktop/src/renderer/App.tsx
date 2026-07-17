import { useCallback, useEffect, useState } from 'react';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry, GlyphFamily, Session } from '@shared/types';
import { parseCatalog } from './catalog/schema';
import { platformAtom, modalityAtom, displayModeAtom, applyDomAttrs } from './input/inputMode';
import { themeAtom } from './theme';
import { sessionAtom } from './lib/session';
import { useInput } from './input/useInput';
import { Library } from './screens/Library';
import { Detail } from './screens/Detail';
import { Settings } from './screens/Settings';
import { Login } from './screens/Login';
import { Account } from './screens/Account';
import { ButtonHintBar } from './components/ButtonHintBar';
import { TopBar } from './components/TopBar';

init({ debug: false, visualDebug: false });

type Route = { name: 'library' } | { name: 'detail'; entry: AppEntry } | { name: 'settings' } | { name: 'login' } | { name: 'account' };

export function App() {
  const [route, setRoute] = useState<Route>({ name: 'library' });
  const [entries, setEntries] = useState<AppEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [family, setFamily] = useState<GlyphFamily>('generic');
  const setPlatform = useSetAtom(platformAtom);
  const modality = useAtomValue(modalityAtom);
  const mode = useAtomValue(displayModeAtom);
  const theme = useAtomValue(themeAtom);
  const [session, setSession] = useAtom(sessionAtom);
  const [favorites, setFavorites] = useState<string[]>([]);

  const refreshLibrary = useCallback(() => {
    window.loadkit.getLibrary().then((l) => setFavorites(l.favorites)).catch(() => {});
  }, []);

  useEffect(() => {
    window.loadkit.getSession().then((s) => {
      setSession(s);
      if (s) refreshLibrary();
    }).catch(() => {});
  }, [setSession, refreshLibrary]);

  const toggleFavorite = useCallback((slug: string, on: boolean) => {
    setFavorites((f) => (on ? [...new Set([...f, slug])] : f.filter((s) => s !== slug)));
    window.loadkit.toggleFavorite(slug, on).catch(() => {});
  }, []);

  useEffect(() => {
    window.loadkit.getCatalog().then((c) => { setEntries(parseCatalog(c)); setLoaded(true); }).catch(() => setLoaded(true));
  }, []);
  useEffect(() => { window.loadkit.getPlatformInfo().then(setPlatform); }, [setPlatform]);
  useEffect(() => { applyDomAttrs(document, modality, mode); }, [modality, mode]);
  useEffect(() => { document.documentElement.setAttribute('data-theme', theme); }, [theme]);
  useEffect(() => {
    // Global Back/Escape: pops detail/settings back to Library. Deliberately does NOT
    // filter isTrusted — this must catch both a real hardware Escape and InputBridge's
    // synthetic Escape (dispatched for the gamepad `back` intent), unlike the modality
    // listener in useInput which correctly ignores synthetic keydowns.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setRoute((r) =>
        r.name === 'detail' || r.name === 'settings' || r.name === 'login' || r.name === 'account'
          ? { name: 'library' }
          : r,
      );
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  const onMenu = useCallback(
    () => setRoute((r) => (r.name === 'settings' ? { name: 'library' } : { name: 'settings' })),
    [],
  );
  useInput(setFamily, onMenu);

  return (
    <div className="flex h-full flex-col" style={{ padding: 'var(--overscan)' }}>
      <TopBar
        route={route.name}
        onHome={() => setRoute({ name: 'library' })}
        onSettings={() => setRoute({ name: 'settings' })}
        onAccount={() => setRoute(session ? { name: 'account' } : { name: 'login' })}
      />
      <main className="relative flex-1 overflow-y-auto pb-24">
        {route.name === 'library' && <Library entries={entries} loading={!loaded} favorites={favorites} onOpen={(e) => setRoute({ name: 'detail', entry: e })} />}
        {route.name === 'detail' && (
          <Detail entry={route.entry} onBack={() => setRoute({ name: 'library' })}
            favorited={favorites.includes(route.entry.id)}
            onToggleFavorite={session ? (on) => toggleFavorite(route.entry.id, on) : undefined} />
        )}
        {route.name === 'settings' && <Settings onBack={() => setRoute({ name: 'library' })} />}
        {route.name === 'login' && (
          <Login onBack={() => setRoute({ name: 'library' })}
            onAuthed={(s: Session) => { setSession(s); refreshLibrary(); setRoute({ name: 'account' }); }} />
        )}
        {route.name === 'account' && session && (
          <Account session={session} onBack={() => setRoute({ name: 'library' })}
            onSignedOut={() => { setSession(null); setFavorites([]); setRoute({ name: 'library' }); }} />
        )}
        {route.name === 'account' && !session && (
          <Login onBack={() => setRoute({ name: 'library' })}
            onAuthed={(s: Session) => { setSession(s); refreshLibrary(); setRoute({ name: 'account' }); }} />
        )}
      </main>
      <ButtonHintBar family={family}
        hints={{ confirm: 'Select', back: 'Back', altAction: 'Menu' }} />
    </div>
  );
}
