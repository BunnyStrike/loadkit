import { useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentFocusKey, setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { useAtomValue } from 'jotai';
import { StatusChip } from '@novalite/rig-ui';
import type { ModDevice } from '@shared/mods';
import { libraryIdentity, type GameLibraryEntry } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { platformAtom } from '../input/inputMode';
import { focusWhenReady } from '../lib/focusWhenReady';
import { mainView, primaryControl } from '../lib/modActions';
import { MOD_BADGE, NOT_AVAILABLE_HERE } from '../lib/modTile';
import { MODS_GAME_KEY } from '../lib/useMods';
import { CATALOG_UNAVAILABLE_COPY } from '../lib/modCopy';
import { GameHero } from '../components/GameHero';
import { GameTabs, gameTabFocusKey, type GameTabId } from '../components/GameTabs';
import { FocusButton } from '../components/FocusButton';
import { PinButton } from '../components/PinButton';
import { LibraryButton } from '../components/mods/LibraryButton';
import { ModLoadFailure } from '../components/mods/ModLoadFailure';
import { ModNotes, ModPrimaryActions, ModSecondaryActions, SteamFolderButton } from '../components/mods/ModManagement';
import { Card, DevicesCard, MadeByCard, NeedsCard, SetUpCard, controllerSentence, displaySentence } from '../components/mods/ModCards';
import { PreviewCard, ProgressLines, SetupSteps, TileRestartConfirm } from '../components/mods/modUi';
import { useModPage } from '../components/mods/useModPage';

const BACK_KEY = 'game-details::back';
const TABS: { id: GameTabId; label: string }[] = [{ id: 'overview', label: 'Overview' }, { id: 'settings', label: 'Settings' }];

/**
 * A mod's own page, as if it were a game: a hero with the "Mod · Half-Life" chip, where it stands, and Play, Add to Steam and the
 * library button; then Overview (what it needs, your devices, who made it, what Loadkit set up) and Settings (how it is shown and
 * played). Everything that can change something is the same operation the Mods tab uses, so the two never disagree.
 */
export function ModDetails({ entry, onBack }: { entry: GameLibraryEntry; onBack: () => void }) {
  const { appId: modId, name: title } = libraryIdentity(entry);
  const about = entry.mod?.about;
  const supported = useAtomValue(platformAtom).os === 'linux';
  const [tab, setTab] = useState<GameTabId>('overview');
  const [devices, setDevices] = useState<ModDevice[] | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const readDevices = useCallback(() => {
    void Promise.resolve(window.loadkit.mods.modDevices?.()).then((rows) => { if (live.current) setDevices(rows ?? []); }).catch(() => { if (live.current) setDevices([]); });
  }, []);
  useEffect(readDevices, [readDevices]);
  const { mods, views, ops, keys } = useModPage(MODS_GAME_KEY, modId, readDevices);
  const view = mainView(views);
  const installed = view?.status === 'installed';
  const inLibrary = mods.loaded && !mods.failed ? mods.libraryMods.includes(modId) : !!entry.mod?.inLibrary;
  const halfLife = !!entry.mod?.halfLifeInstalled;
  const catalogState = view?.catalogState ?? entry.mod?.catalogState ?? 'listed';
  const withdrawn = catalogState === 'withdrawn';
  const detailsUnavailable = catalogState === 'unavailable';
  const canInstallHere = supported && halfLife && !installed && !!view?.canDownload;
  const hereReason = !supported ? NOT_AVAILABLE_HERE : !halfLife ? 'Needs Half-Life' : withdrawn ? 'No longer in the catalog' : detailsUnavailable ? CATALOG_UNAVAILABLE_COPY : undefined;

  const { ref, focusKey } = useFocusable({ focusKey: 'game-details-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true });
  // Mount: Back is a real control that is always there. Once the mods are read, the controller moves to the mod's next step (Play, Install…) if
  // it has not been moved on already.
  useEffect(() => { setFocus(BACK_KEY); }, []);
  const settled = useRef(false);
  useEffect(() => {
    if (!mods.loaded || settled.current) return;
    settled.current = true;
    if (supported && view && getCurrentFocusKey() === BACK_KEY) focusWhenReady(keys(primaryControl(view), view), () => getCurrentFocusKey() === BACK_KEY);
  }, [mods.loaded, supported, view, keys]);

  const libraryChanged = useCallback(async () => {
    const rows = await mods.refresh().catch(() => undefined);
    const library = await Promise.resolve(window.loadkit.mods.libraryMods?.()).catch(() => undefined);
    // Not in the library and not installed here: nothing is left to have a page for.
    if (live.current && library && !library.includes(modId) && !(rows ?? views).some((row) => row.status === 'installed')) onBack();
  }, [mods, modId, views, onBack]);
  // After "Try again" or a new Steam folder works: the failure block (and the control that had the controller) is gone, so the next step takes it.
  const retry = useCallback(async () => {
    const rows = await mods.refresh();
    const next = mainView(rows.filter((row) => row.modId === modId));
    focusWhenReady(next ? keys(primaryControl(next), next) : BACK_KEY);
  }, [mods, modId, keys]);
  const library = (
    <LibraryButton modId={modId} title={title} inLibrary={inLibrary} installedHere={!!installed} focusKey="mod-details::library" onChanged={libraryChanged}
      onUninstall={supported && installed && view?.canRemove ? () => ops.prepare(view, 'remove') : undefined} uninstallBusy={ops.busy || !!ops.preview} />
  );
  const selectTab = (id: GameTabId) => { setTab(id); setFocus(gameTabFocusKey(id)); };
  const openSource = () => void ops.run(() => window.loadkit.mods.openSource(modId));
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="w-full">
        <GameHero name={title} art={entry.mod?.art ?? {}} wide
          top={<FocusButton focusKey={BACK_KEY} variant="ghost" onPress={onBack}>Back</FocusButton>}>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[0.8em]">
            <span className="rounded-full border border-line bg-surface/90 px-2 py-0.5 text-[0.75em] font-medium uppercase tracking-wider text-muted">{MOD_BADGE}</span>
            {installed ? <StatusChip tone="success">Installed</StatusChip> : <StatusChip tone="neutral">Available</StatusChip>}
            {inLibrary && <StatusChip tone="info">In your library</StatusChip>}
            {withdrawn && <StatusChip tone="warn">No longer in the catalog</StatusChip>}
            {detailsUnavailable && <StatusChip tone="neutral">{CATALOG_UNAVAILABLE_COPY}</StatusChip>}
            {!supported ? <StatusChip tone="neutral">{NOT_AVAILABLE_HERE}</StatusChip> : !halfLife ? <StatusChip tone="warn">Needs Half-Life</StatusChip> : null}
          </div>
          <div className="mt-4">
            {supported && views.map((row) => (
              <div key={row.installationId}>
                {views.length > 1 && <p className="break-all text-[0.8em] text-muted">{row.location}</p>}
                <ModNotes view={row} />
                <SetupSteps view={row} ops={ops} keys={keys} />
              </div>
            ))}
            {supported && mods.failed && <ModLoadFailure onRetry={retry} folderKey={keys('steam-folder')} retryKey="managed-mod-retry" />}
            {/* One row of actions, always the same place in the tree, so the library button (and a question it is asking) survives the mods loading. */}
            <div className="flex flex-wrap items-center gap-2">
              {supported && views.map((row) => <ModPrimaryActions key={row.installationId} view={row} ops={ops} keys={keys} />)}
              {library}
              <PinButton gameKey={`mod:${modId}`} />
            </div>
            {supported && views.map((row) => <TileRestartConfirm key={row.installationId} view={row} ops={ops} keys={keys} />)}
          </div>
          {!supported && <p className="mt-2 text-[0.85em] text-muted">{NOT_AVAILABLE_HERE}. Your library keeps it for when it is.</p>}
          {supported && !halfLife && <p className="mt-2 text-[0.85em] text-muted">This mod needs your own copy of Half-Life. Install Half-Life in Steam first.</p>}
          <PreviewCard ops={ops} keys={keys} />
          <ProgressLines ops={ops} keys={keys} />
        </GameHero>
        <div className="mx-auto w-full max-w-[72rem] px-5 pb-5">
          <GameTabs tabs={TABS} active={tab} onChange={selectTab} />
          {tab === 'overview' ? (
            <div className="mt-5 grid gap-4 md:grid-cols-2" data-testid="overview-grid">
              <NeedsCard halfLife={halfLife} supported={supported} />
              <DevicesCard devices={devices} modId={modId} hereInstalled={!!installed} hereCanInstall={canInstallHere} hereReason={hereReason}
                installKey="mod-details::install-here"
                onInstallHere={() => { if (view) void ops.prepare(view, 'install', 'download'); }} />
              <MadeByCard about={about} sourceKey="mod-details::source" onOpenSource={openSource} />
              <SetUpCard view={view} />
              {supported && view && (
                <Card title="Manage">
                  <div className="flex flex-wrap gap-2">
                    {views.map((row) => <ModSecondaryActions key={row.installationId} view={row} ops={ops} keys={keys} />)}
                    {!mods.failed && <SteamFolderButton ops={ops} keys={keys} />}
                  </div>
                </Card>
              )}
            </div>
          ) : (
            <div className="mt-5 grid gap-4 md:grid-cols-2">
              <Card title="Display"><p>{displaySentence(view)}</p><p className="mt-1 text-muted">Loadkit picks this for the mod, so there is nothing to set.</p></Card>
              <Card title="Controller"><p>{controllerSentence(view)}</p><p className="mt-1 text-muted">Loadkit picks this for the mod, so there is nothing to set.</p></Card>
            </div>
          )}
        </div>
      </div>
    </FocusProvider>
  );
}
