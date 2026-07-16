import { useCallback, useEffect, useState } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry, GlyphFamily } from '@shared/types';
import { parseCatalog } from './catalog/schema';
import { platformAtom, modalityAtom, displayModeAtom, applyDomAttrs } from './input/inputMode';
import { themeAtom } from './theme';
import { useInput } from './input/useInput';
import { Library } from './screens/Library';
import { Detail } from './screens/Detail';
import { Settings } from './screens/Settings';
import { ButtonHintBar } from './components/ButtonHintBar';
import { TopBar } from './components/TopBar';

init({ debug: false, visualDebug: false });

type Route = { name: 'library' } | { name: 'detail'; entry: AppEntry } | { name: 'settings' };

export function App() {
  const [route, setRoute] = useState<Route>({ name: 'library' });
  const [entries, setEntries] = useState<AppEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [family, setFamily] = useState<GlyphFamily>('generic');
  const setPlatform = useSetAtom(platformAtom);
  const modality = useAtomValue(modalityAtom);
  const mode = useAtomValue(displayModeAtom);
  const theme = useAtomValue(themeAtom);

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
      setRoute((r) => (r.name === 'detail' || r.name === 'settings' ? { name: 'library' } : r));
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
      />
      <main className="relative flex-1 overflow-y-auto pb-24">
        {route.name === 'library' && <Library entries={entries} loading={!loaded} onOpen={(e) => setRoute({ name: 'detail', entry: e })} />}
        {route.name === 'detail' && <Detail entry={route.entry} onBack={() => setRoute({ name: 'library' })} />}
        {route.name === 'settings' && <Settings onBack={() => setRoute({ name: 'library' })} />}
      </main>
      <ButtonHintBar family={family}
        hints={{ confirm: 'Select', back: 'Back', altAction: 'Menu' }} />
    </div>
  );
}
