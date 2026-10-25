import type { ModView } from '@shared/mods';
import type { ModControl } from './useModOperations';

/** Focus keys of the controls on a mod's own page. The confirms and the Steam folder button are one per page; the rest are per installation. */
const ONE_PER_PAGE: ModControl[] = ['steam-cancel', 'steam-restart', 'tile-cancel', 'tile-restart', 'confirm', 'cancel', 'cancel-download', 'steam-folder'];
export const pageKey = (control: ModControl, view?: ModView): string =>
  view && !ONE_PER_PAGE.includes(control) ? `managed-mod-${control}-${view.installationId}` : `managed-mod-${control}`;
