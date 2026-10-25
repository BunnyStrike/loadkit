import type { ReactNode } from 'react';
import { StatusChip } from '@novalite/rig-ui';
import type { ModView } from '@shared/mods';
import { canRepair, needsUpdate } from '../../lib/modActions';
import { ModAction, SetupSteps } from './modUi';
import type { ModControl, ModOperations } from './useModOperations';

type Keys = (control: ModControl, view?: ModView) => string;
interface Part { view: ModView; ops: ModOperations; keys: Keys }

/** What is true of this installation, in words: keyboard-and-mouse only, the reason Play or Install is not offered, and how well tested it is. */
export function ModNotes({ view }: { view: ModView }) {
  return (
    <>
      {view.input === 'keyboard-mouse' && (
        <p className="mb-2 text-[0.85em] text-muted">
          Keyboard and mouse only: this 2006 mod doesn’t support a controller.
        </p>
      )}
      <p role="status" className="mb-2 flex flex-wrap items-center gap-2 text-[0.85em] text-muted">
        {view.status === 'installed' && <StatusChip tone="success">Installed</StatusChip>}
        {view.reason}
      </p>
      {view.canLaunch && view.tested && !view.tested.tested && (
        <p className="mb-2 text-[0.85em] text-muted">
          Not tested on your setup yet: {(view.tested.differs ?? []).join(', ')} differ from what we tested. It may still work.
        </p>
      )}
    </>
  );
}

/** Play, Add to Steam, and the way to get the mod (or its newer release): the actions that matter first. `extra` (the library button)
 *  comes after Add to Steam. */
export function ModPrimaryActions({ view, ops, keys, extra }: Part & { extra?: ReactNode }) {
  return (
    <>
      {view.canLaunch && (
        <ModAction id={keys('play', view)} variant="primary" disabled={ops.busy} onClick={() => void ops.play(view)}>
          Play {view.title}
        </ModAction>
      )}
      {ops.tilesOffered && view.status === 'installed' && (
        <ModAction id={keys('tile', view)} disabled={ops.busy || !!ops.preview} onClick={() => void ops.changeTile(view, false)}>
          {view.inSteam ? 'Remove from Steam' : 'Add to Steam'}
        </ModAction>
      )}
      {extra}
      {view.canDownload && view.status !== 'installed' && (
        <ModAction id={keys('download', view)} variant="primary" disabled={ops.busy || !!ops.preview}
          onClick={() => void ops.prepare(view, 'install', 'download')}>
          Download and install
        </ModAction>
      )}
      {needsUpdate(view) && (
        <ModAction id={keys('download', view)} variant="primary" disabled={ops.busy || !!ops.preview}
          onClick={() => void ops.prepare(view, 'update', 'download')}>
          Update
        </ModAction>
      )}
    </>
  );
}

/** The rest: repair, installing from a file, removing, restoring an interrupted change, and the author's page. */
export function ModSecondaryActions({ view, ops, keys }: Part) {
  return (
    <>
      {canRepair(view) && (
        <ModAction id={keys('repair', view)} disabled={ops.busy || !!ops.preview} onClick={() => void ops.prepare(view, 'update', 'download')}>
          Repair
        </ModAction>
      )}
      {view.canImport && (
        <ModAction id={keys('import', view)} disabled={ops.busy || !!ops.preview}
          onClick={() => void ops.prepare(view, view.status === 'installed' ? 'update' : 'install')}>
          {view.status === 'installed' ? 'Choose update archive' : 'Use a file I downloaded'}
        </ModAction>
      )}
      {view.canRemove && (
        <ModAction id={keys('remove', view)} disabled={ops.busy || !!ops.preview} onClick={() => void ops.prepare(view, 'remove')}>
          Remove mod
        </ModAction>
      )}
      {view.canRecover && (
        <ModAction id={keys('recover', view)} disabled={ops.busy}
          onClick={() => void ops.run(async () => {
            const result = await window.loadkit.mods.recover(view.installationId, view.modId);
            if (!result.ok) throw new Error(result.reason);
            await ops.settle(false);
          })}>
          Restore interrupted change
        </ModAction>
      )}
      <ModAction id={keys('source', view)} disabled={ops.busy} onClick={() => void ops.run(() => window.loadkit.mods.openSource(view.modId))}>
        Get mod archive
      </ModAction>
    </>
  );
}

/** Choose the Steam folder, for when Loadkit cannot find Half-Life or Steam. */
export function SteamFolderButton({ ops, keys }: { ops: ModOperations; keys: Keys }) {
  return (
    <ModAction id={keys('steam-folder')} disabled={ops.busy || !!ops.preview}
      onClick={() => void ops.run(async () => { if (await window.loadkit.mods.chooseSteamRoot()) await ops.settle(false); })}>
      Choose Steam folder
    </ModAction>
  );
}
export { SetupSteps };
