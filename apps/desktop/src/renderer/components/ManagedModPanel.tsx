import type { ReactNode } from 'react';
import { ModAction, PreviewCard, ProgressLines, SetupSteps, TileRestartConfirm } from './mods/modUi';
import { ModNotes, ModPrimaryActions, ModSecondaryActions, SteamFolderButton } from './mods/ModManagement';
import { useModPage } from './mods/useModPage';

/**
 * Everything that can be done to ONE mod on this device in a single card: install, update, repair and remove (each shows what will
 * change and waits for a confirm), Play, the Steam tile, and the Steam settings a route needs. It reads the mods itself, answers a
 * Steam tile's request to play this mod or to install it, and tells the page (`onChanged`) when something it shows may have changed.
 * A mod's own page splits the same parts between its top and its Overview (screens/ModDetails.tsx).
 */
export function ManagedModPanel({ gameKey, modId, extraActions, onChanged }: {
  gameKey: 'steam:70' | string;
  modId: string;
  /** Controls the page wants in the action row (the library button), after Play and Add to Steam. */
  extraActions?: ReactNode;
  onChanged?: () => void;
}) {
  const { views, ops, keys } = useModPage(gameKey, modId, onChanged);
  const title = views[0]?.title ?? modId;
  return (
    <section className="mt-5" aria-label={`${title} mod`}>
      <div className="rounded-sm2 border border-line p-3">
        <p className="text-[0.85em] text-muted">
          Requires your own Half-Life. Loadkit downloads the mod from its publisher and checks it before installing.
        </p>
        {views.map((view) => (
          <div key={view.installationId} className="mt-3">
            {views.length > 1 && <p className="break-all text-[0.8em] text-muted">{view.location}</p>}
            <ModNotes view={view} />
            <SetupSteps view={view} ops={ops} keys={keys} />
            <div className="flex flex-wrap gap-2">
              <ModPrimaryActions view={view} ops={ops} keys={keys} extra={extraActions} />
              <ModSecondaryActions view={view} ops={ops} keys={keys} />
            </div>
            <TileRestartConfirm view={view} ops={ops} keys={keys} />
          </div>
        ))}
        {!views.length && (
          <div className="mt-3 flex flex-wrap gap-2">
            {extraActions}
            <ModAction id={keys('source')} disabled={ops.busy} onClick={() => void ops.run(() => window.loadkit.mods.openSource(modId))}>
              Get mod archive
            </ModAction>
          </div>
        )}
        <PreviewCard ops={ops} keys={keys} />
        <div className="mt-3"><SteamFolderButton ops={ops} keys={keys} /></div>
        <ProgressLines ops={ops} keys={keys} />
      </div>
    </section>
  );
}
