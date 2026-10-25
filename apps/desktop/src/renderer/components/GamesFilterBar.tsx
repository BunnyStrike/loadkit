import { useEffect, useState } from 'react';
import { setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { FocusProvider } from '../lib/FocusProvider';
import { STORE_LABEL } from '../lib/gameDisplay';
import { DEFAULT_GAMES_FILTER, isFilterActive, type GamesFilter, type KindFilter, type PlatformFilter, type SortKey, type StatusFilter } from '../lib/gamesFilter';
import { FocusButton } from './FocusButton';
import { FilterSelect } from './FilterSelect';
import { SELECTED, SegmentGroup } from './SegmentGroup';

const key = (name: string) => `games-bar::${name}`;

const KIND_OPTIONS: { value: KindFilter; label: string }[] = [
  { value: 'all', label: 'All' }, { value: 'games', label: 'Games' }, { value: 'mods', label: 'Mods' },
];
const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All' }, { value: 'installed', label: 'Installed' },
  { value: 'not-installed', label: 'Not installed' }, { value: 'has-fixes', label: 'Has fixes' }, { value: 'pinned', label: 'Pinned' },
];
// Mods are not a store: Show: Mods lists them.
const STORE_OPTIONS = [{ value: 'all' as const, label: 'All' },
  ...(Object.entries(STORE_LABEL) as [keyof typeof STORE_LABEL, string][]).filter(([value]) => value !== 'mod').map(([value, label]) => ({ value, label }))];
const PLATFORM_OPTIONS: { value: PlatformFilter; label: string }[] = [
  { value: 'all', label: 'Any' }, { value: 'mac', label: 'Mac' }, { value: 'windows', label: 'Windows' },
  { value: 'linux', label: 'Linux' }, { value: 'unknown', label: 'Unknown' },
  { value: 'as-verified', label: 'Apple Silicon: verified' }, { value: 'as-reported', label: 'Apple Silicon: reported' },
];
const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: 'last-played', label: 'Last played' }, { value: 'name', label: 'Name' },
];

const DISCLAIMER = 'Native versions listed by the store. Mac availability does not confirm Apple Silicon support; Linux does not include Proton. Platform details and artwork load gradually. Epic store platform support is currently unknown. Apple Silicon filters use curated results checked within 180 days; open details for the tested configuration.';

function InfoSheet({ onClose }: { onClose: () => void }) {
  const { ref, focusKey } = useFocusable({ focusKey: 'games-bar-info', isFocusBoundary: true, trackChildren: true });
  useEffect(() => { setFocus(key('info-ok')); }, []);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);
  return (
    <FocusProvider value={focusKey}>
      <div className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto bg-[rgba(6,7,9,0.74)] p-4 backdrop-blur-sm">
        <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="games-bar-info-title"
          className="flex w-full max-w-[34rem] flex-col gap-5 rounded-[1.25rem] border border-line-strong bg-s2 p-7 shadow-[0_40px_90px_-30px_rgba(0,0,0,0.9)]">
          <h2 id="games-bar-info-title" className="font-display text-[1.5em] font-bold leading-none text-fg">About platform labels</h2>
          <p className="text-[0.9em] text-muted">{DISCLAIMER}</p>
          <div><FocusButton focusKey={key('info-ok')} variant="primary" onPress={onClose}>OK</FocusButton></div>
        </div>
      </div>
    </FocusProvider>
  );
}

export function GamesFilterBar({ filter, onChange }: { filter: GamesFilter; onChange: (f: GamesFilter) => void }) {
  const [info, setInfo] = useState(false);
  const closeInfo = () => { setInfo(false); setFocus(key('info')); };
  const set = <K extends keyof GamesFilter>(k: K, v: GamesFilter[K]) => onChange({ ...filter, [k]: v });
  const active = isFilterActive(filter);
  return (
    <div role="toolbar" aria-label="Filters" className="mt-4 flex flex-wrap items-center gap-2.5 rounded-tile border border-line bg-surface/40 p-2.5">
      <SegmentGroup label="Show" options={KIND_OPTIONS} value={filter.kind} keyPrefix={key('kind')} onChange={(v) => set('kind', v)} />
      <div role="group" aria-label="Status" className="flex gap-1 rounded-sm2 border border-line bg-s1 p-1">
        {STATUS_OPTIONS.map((o) => (
          <FocusButton key={o.value} focusKey={key(`status::${o.value}`)} variant={filter.status === o.value ? 'secondary' : 'ghost'}
            selected={filter.status === o.value} pressed={filter.status === o.value} hoverFocus className={SELECTED}
            onPress={() => { set('status', o.value); setFocus(key(`status::${o.value}`)); }}>{o.label}</FocusButton>
        ))}
      </div>
      <FilterSelect label="Store" value={filter.store} options={STORE_OPTIONS} focusKey={key('store')} onChange={(v) => set('store', v)} />
      <FilterSelect label="Runs on" value={filter.platform} options={PLATFORM_OPTIONS} focusKey={key('platform')} onChange={(v) => set('platform', v)} />
      {active && (
        <FocusButton focusKey={key('clear')} variant="ghost" hoverFocus
          onPress={() => { onChange({ ...DEFAULT_GAMES_FILTER, sort: filter.sort }); setFocus(key('status::all')); }}>Clear filters</FocusButton>
      )}
      <div className="flex-1" />
      <FilterSelect label="Sort" value={filter.sort} options={SORT_OPTIONS} focusKey={key('sort')} onChange={(v) => set('sort', v)} />
      <FocusButton focusKey={key('info')} variant="ghost" ariaLabel="About platform labels" hoverFocus onPress={() => setInfo(true)}>ⓘ</FocusButton>
      {info && <InfoSheet onClose={closeInfo} />}
    </div>
  );
}
