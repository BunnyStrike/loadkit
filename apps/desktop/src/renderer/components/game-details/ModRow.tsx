import { useAtomValue } from 'jotai';
import { StatusChip } from '@novalite/rig-ui';
import type { ModView } from '@shared/mods';
import { platformAtom } from '../../input/inputMode';
import { formatBytes } from '../../lib/downloads';
import { composeModArt, type ModBase } from '@shared/mod-entry';
import { CATALOG_UNAVAILABLE_COPY, notTestedNote } from '../../lib/modCopy';
import { NOT_AVAILABLE_HERE } from '../../lib/modTile';
import { canRepair, isPlayable, mainView, needsUpdate } from '../../lib/modActions';
import { CoverArt } from '../CoverArt';
import { FocusButton } from '../FocusButton';
import { ActionMenu, type ActionMenuItem } from '../mods/ActionMenu';
import { LibraryButton } from '../mods/LibraryButton';
import { ModAction, PreviewCard, ProgressLines, SetupSteps, TileRestartConfirm } from '../mods/modUi';
import { useModOperations, type ModControl } from '../mods/useModOperations';

const rowKey = (modId: string) => (control: ModControl | 'open' | 'library' | 'menu', view?: ModView): string =>
  `mods-tab::${modId}::${control}${view && ['configure', 'recheck'].includes(control) ? `::${view.installationId}` : ''}`;

/** The tested line of a row: only said when Play is offered, and only as much as is known. */
export function testedNote(view: ModView): string | undefined {
  if (!view.canLaunch || !view.tested) return undefined;
  return view.tested.tested
    ? 'Tested on your setup.'
    : notTestedNote(view.tested.differs);
}

/**
 * One mod on the Mods tab: cover, title (which opens the mod's page), credits, summary, where it stands (Installed / In your library /
 * Available), the tested note, the size, and the actions that fit. Installed: Play, the library button and a ••• menu (Add to Steam,
 * Update, Repair, Remove, Source page). Not installed: Install and the library button. Each row has its own operations, so installing
 * one mod never disables another's buttons.
 */
export function ModRow({ views, inLibrary, baseArt, onOpenMod, refresh, onLibraryChanged }: {
  /** The mod's views, one per Half-Life installation (usually one). */
  views: ModView[];
  inLibrary: boolean;
  /** Half-Life's art: what the cover shows for an image the mod has no verified copy of, the same as its tile and its page. */
  baseArt: ModBase['art'];
  onOpenMod(modId: string): void;
  refresh(): Promise<ModView[]>;
  onLibraryChanged(): void | Promise<unknown>;
}) {
  const view = mainView(views)!;
  const keys = rowKey(view.modId);
  const supported = useAtomValue(platformAtom).os === 'linux';
  const ops = useModOperations({
    key: keys,
    refresh,
    // After a change the row's own primary action: Play once it can be played, else Install, else the library button.
    primary: (rows) => {
      const now = mainView(rows.filter((row) => row.modId === view.modId));
      if (!now) return keys('library');
      if (isPlayable(now)) return keys('play', now);
      if (now.status === 'installed' || now.status === 'recovery-needed') {
        return now.setup ? keys(now.setup.canConfigure ? 'configure' : 'recheck', now) : now.canRecover ? keys('recover', now) : keys('menu');
      }
      return now.canDownload ? keys('download', now) : keys('library');
    },
  });
  const installed = view.status === 'installed';
  const note = testedNote(view);
  const about = view.about;
  const menu: ActionMenuItem[] = [];
  if (supported && installed) {
    if (ops.tilesOffered) menu.push({ id: 'tile', label: view.inSteam ? 'Remove from Steam' : 'Add to Steam', disabled: ops.busy || !!ops.preview, onSelect: () => void ops.changeTile(view, false) });
    if (needsUpdate(view)) menu.push({ id: 'update', label: 'Update', disabled: ops.busy || !!ops.preview, onSelect: () => void ops.prepare(view, 'update', 'download') });
    if (canRepair(view)) menu.push({ id: 'repair', label: 'Repair', disabled: ops.busy || !!ops.preview, onSelect: () => void ops.prepare(view, 'update', 'download', 'repair') });
    if (view.canRemove) menu.push({ id: 'remove', label: 'Remove (keeps saves)', danger: true, disabled: ops.busy || !!ops.preview, onSelect: () => void ops.prepare(view, 'remove') });
  }
  if (supported && installed) menu.push({ id: 'source', label: 'Source page', disabled: ops.busy, onSelect: () => void ops.run(() => window.loadkit.mods.openSource(view.modId)) });
  return (
    <article aria-label={view.title} className="rounded-sm2 border border-line bg-surface p-3">
      <div className="flex gap-3">
        <CoverArt name={view.title} kind="cover-2:3" className="aspect-[2/3] w-[4.5rem] shrink-0 rounded-sm2 border border-line"
          art={composeModArt(baseArt, about?.artwork)} />
        <div className="min-w-0 flex-1">
          <FocusButton focusKey={keys('open')} variant="ghost" scrollOnFocus hoverFocus onPress={() => onOpenMod(view.modId)}
            className="max-w-full !px-1 font-display text-[1.05em] text-fg">
            {view.title}
          </FocusButton>
          {about && (about.authors.length > 0 || about.year) && (
            <p className="mt-0.5 text-[0.8em] text-muted">{[about.authors.join(', ') || null, about.year ?? null].filter(Boolean).join(' · ')}</p>
          )}
          {about?.summary && <p className="mt-1 text-[0.85em] text-fg">{about.summary}</p>}
          <p className="mt-2 flex flex-wrap items-center gap-2 text-[0.8em] text-muted">
            {installed ? <StatusChip tone="success">Installed</StatusChip> : <StatusChip tone="neutral">Available</StatusChip>}
            {inLibrary && <StatusChip tone="info">In your library</StatusChip>}
            {view.catalogState === 'withdrawn' && <StatusChip tone="warn">No longer in the catalog</StatusChip>}
            {view.catalogState === 'unavailable' && <StatusChip tone="neutral">{CATALOG_UNAVAILABLE_COPY}</StatusChip>}
            {about && <span>{formatBytes(about.sizeBytes)}</span>}
          </p>
          {note && <p className="mt-1 text-[0.8em] text-muted">{note}</p>}
          {view.reason && <p role="status" className="mt-1 text-[0.8em] text-muted">{view.reason}</p>}
          {!supported && <p className="mt-1 text-[0.85em] text-muted">{NOT_AVAILABLE_HERE}.</p>}
        </div>
      </div>
      {supported && <div className="mt-2"><SetupSteps view={view} ops={ops} keys={keys} /></div>}
      <div className="mt-2 flex flex-wrap gap-2">
        {supported && view.canLaunch && (
          <ModAction id={keys('play', view)} variant="primary" disabled={ops.busy} onClick={() => void ops.play(view)}>Play</ModAction>
        )}
        {supported && !installed && view.canDownload && (
          <ModAction id={keys('download', view)} variant="primary" disabled={ops.busy || !!ops.preview}
            onClick={() => void ops.prepare(view, 'install', 'download')}>
            Install
          </ModAction>
        )}
        {supported && view.canRecover && (
          <ModAction id={keys('recover', view)} disabled={ops.busy}
            onClick={() => void ops.run(async () => {
              const result = await window.loadkit.mods.recover(view.installationId, view.modId);
              if (!result.ok) throw new Error(result.reason);
              await ops.settle(true);
            })}>
            Restore interrupted change
          </ModAction>
        )}
        <LibraryButton modId={view.modId} title={view.title} inLibrary={inLibrary} installedHere={installed} focusKey={keys('library')} onChanged={onLibraryChanged}
          onUninstall={supported && installed && view.canRemove ? () => ops.prepare(view, 'remove') : undefined} uninstallBusy={ops.busy || !!ops.preview} />
        {supported && installed && <ActionMenu focusKey={keys('menu')} items={menu} />}
      </div>
      <TileRestartConfirm view={view} ops={ops} keys={keys} />
      <PreviewCard ops={ops} keys={keys} />
      <ProgressLines ops={ops} keys={keys} />
    </article>
  );
}
