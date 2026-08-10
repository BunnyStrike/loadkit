import type { UpdateStatus } from '../../shared/types';

function label(status: UpdateStatus): string | null {
  switch (status.kind) {
    case 'idle': return null;
    case 'downloading': return `Downloading update ${status.version}...`;
    case 'ready': return `Update ${status.version} ready - applies when you quit`;
    case 'just-updated': return `Updated to ${status.version}`;
    case 'available-manual': return `Version ${status.version} available at getloadkit.com`;
  }
}

/** Quiet, non-interactive. There is nothing to press, so there is nothing here for the
 *  spatial-navigation layer to focus - deliberate, because this sits in a header that is
 *  driven by a controller. */
export function UpdateStatusLine({ status }: { status: UpdateStatus }) {
  const text = label(status);
  if (!text) return null;
  return (
    <span className="font-display text-[0.7em] uppercase tracking-wider text-muted" role="status">
      {text}
    </span>
  );
}
