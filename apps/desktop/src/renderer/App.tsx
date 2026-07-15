import { useEffect, useState } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry, GlyphFamily } from '@shared/types';
import { parseCatalog } from './catalog/schema';
import { platformAtom, modalityAtom, displayModeAtom, applyDomAttrs } from './input/inputMode';
import { useInput } from './input/useInput';
import { Library } from './screens/Library';
import { Detail } from './screens/Detail';
import { Settings } from './screens/Settings';
import { ButtonHintBar } from './components/ButtonHintBar';

init({ debug: false, visualDebug: false });

type Route = { name: 'library' } | { name: 'detail'; entry: AppEntry } | { name: 'settings' };

export function App() {
  const [route, setRoute] = useState<Route>({ name: 'library' });
  const [entries, setEntries] = useState<AppEntry[]>([]);
  const [family, setFamily] = useState<GlyphFamily>('generic');
  const setPlatform = useSetAtom(platformAtom);
  const modality = useAtomValue(modalityAtom);
  const mode = useAtomValue(displayModeAtom);

  useEffect(() => { window.loadkit.getCatalog().then((c) => setEntries(parseCatalog(c))); }, []);
  useEffect(() => { window.loadkit.getPlatformInfo().then(setPlatform); }, [setPlatform]);
  useEffect(() => { applyDomAttrs(document, modality, mode); }, [modality, mode]);
  useInput(setFamily, () => setRoute({ name: 'settings' }));

  return (
    <>
      {route.name === 'library' && <Library entries={entries} onOpen={(e) => setRoute({ name: 'detail', entry: e })} />}
      {route.name === 'detail' && <Detail entry={route.entry} onBack={() => setRoute({ name: 'library' })} />}
      {route.name === 'settings' && <Settings />}
      <ButtonHintBar family={family}
        hints={{ confirm: 'Select', back: 'Back', altAction: 'Menu' }} />
    </>
  );
}
