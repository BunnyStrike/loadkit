import { useStoreLink } from '../lib/useStoreLink';
import { StoreRow } from './StoreRow';

/** The GOG and Epic rows: one hook, one row. */
export function StoreLinkRow({ store, syncEnabled, resumeTick, autoFocusPrimary }: {
  store: 'gog' | 'epic'; syncEnabled: boolean; resumeTick: number; autoFocusPrimary?: boolean;
}) {
  const label = store === 'gog' ? 'GOG' : 'Epic';
  const api = store === 'gog' ? window.loadkit?.gog : window.loadkit?.epic;
  const link = useStoreLink(api, { store, label, focusKey: store, syncEnabled, resumeTick });
  if (!api) return null;
  return <StoreRow store={store} label={label} focusKey={store} statusLine={link.statusLine} chip={link.chip} primary={link.primary} alt={link.alt}
    actions={link.actions} notes={link.notes} note={link.note} alert={link.alert} busy={!!link.busy} autoFocusPrimary={autoFocusPrimary} />;
}
