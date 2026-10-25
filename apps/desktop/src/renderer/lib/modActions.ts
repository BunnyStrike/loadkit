import type { ModView } from '@shared/mods';
import type { ModControl } from '../components/mods/useModOperations';

/** Installed here and Play is allowed. */
export const isPlayable = (view: ModView): boolean => view.status === 'installed' && view.canLaunch;
/** Installed, the catalog has a newer release, and it can be fetched: the thing to do is Update. */
export const needsUpdate = (view: ModView): boolean => view.status === 'installed' && !!view.canDownload && !view.canLaunch;
/** Installed and current: fetching the same release again puts back any file that went missing or changed. */
export const canRepair = (view: ModView): boolean => view.status === 'installed' && !!view.canDownload && view.canLaunch;

/** The mod that stands for a set of installations: one that is installed beats one that is not, so a row or a page never shows "Install"
 *  beside a copy that is already there. */
export function mainView(views: ModView[]): ModView | undefined {
  return views.find((view) => view.status === 'installed') ?? views.find((view) => view.status === 'recovery-needed') ?? views[0];
}

/** The control a mod's page puts the controller on after a change, or a play request that cannot simply play: whatever is the next step. */
export function primaryControl(view: ModView): ModControl {
  if (isPlayable(view)) return 'play';
  if (view.status === 'installed' || view.status === 'recovery-needed') {
    return view.setup ? (view.setup.canConfigure ? 'configure' : 'recheck')
      : view.canRecover ? 'recover'
      : view.canImport ? 'import'
      : 'source';
  }
  return view.canDownload ? 'download' : 'source';
}
