import { useState } from 'react';
import { CoverArt as RigCoverArt } from '@novalite/rig-ui';
import type { AssetKind, ResolvedAsset } from '@shared/types';

/**
 * Cover image over the Rig design system's generated cover (@novalite/rig-ui: the title's hue
 * plus its monogram), so a catalog entry whose cover asset is missing (all seed entries today)
 * still renders as an intentional tile rather than a blank box. The same generated cover
 * appears on CouchRig, so a game looks the same in both apps.
 *
 * What stays here is LoadKit-only: picking the slot out of the unified asset map, and the
 * broken-image state. The real image layers on top when it loads; onError reveals the fallback,
 * and a new URL for the slot gets a fresh try.
 *
 * `art` carries the unified asset map (kind -> ResolvedAsset); `kind` picks which slot this
 * instance renders. A `ref`-only asset (no `url` yet) has nothing displayable until a later
 * task resolves it locally, so it renders the fallback too — never an <img> with an empty src.
 */
export function CoverArt({ name, art, kind, className }: {
  name: string; art: Partial<Record<AssetKind, ResolvedAsset>>; kind: AssetKind; className?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | undefined>();
  const src = art[kind]?.url;
  return (
    <RigCoverArt name={name} className={className}
      src={src && failedSrc !== src ? src : undefined}
      onError={() => setFailedSrc(src)} />
  );
}
