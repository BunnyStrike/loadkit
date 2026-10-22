import type { StatusTone } from '@novalite/rig-ui';
import type { SteamLibraryState, SteamLinkStart, SteamLinkStatus } from '@shared/steam';
import type { StoreAction, StoreButton } from '../components/StoreRow';

export type SteamAttempt = SteamLinkStart & { status: SteamLinkStatus['status']; steamId?: string };

export type SteamRowState = {
  hasApi: boolean;
  library: SteamLibraryState | null;
  attempt: SteamAttempt | null;
  mode: 'desktop' | 'big-picture';
  error: string | null;
  syncEnabled: boolean;
};
export type SteamHandlers = { start(): void; cancel(): void; confirm(): void; retry(): void; refresh(): void; disconnect(): void };
export type SteamRowProps = {
  statusLine: string; chip: { tone: StatusTone; label: string };
  primary?: StoreButton; alt?: StoreButton; actions: StoreAction[]; note?: string; alert?: string; notes: string[];
};

/** Steam's link-attempt flow and library state, as the same row props GOG and Epic produce. */
export function steamRowProps(s: SteamRowState, h: SteamHandlers): SteamRowProps {
  const { library, attempt } = s;
  const unavailable = !s.hasApi || library?.source === 'unavailable' || (!library && !!s.error);
  const notConfigured = library?.source === 'live' && library.configured === false;
  const conn = library?.connection ?? null;
  const out: SteamRowProps = { statusLine: '', chip: { tone: 'neutral', label: 'Checking' }, actions: [], notes: [], alert: s.error ?? undefined };

  if (attempt) {
    out.chip = { tone: 'info', label: 'Signing in' };
    out.primary = { label: 'Cancel', variant: 'secondary', onPress: h.cancel };
    if (attempt.status === 'pending') {
      out.statusLine = s.mode === 'big-picture' ? 'Scan to sign in to Steam on your phone.' : 'Sign in to Steam in your browser, then return here to confirm the account.';
      out.note = `This link expires at ${new Date(attempt.expiresAt).toLocaleTimeString()}.`;
    } else if (attempt.status === 'verified' && attempt.steamId) {
      out.statusLine = conn ? `Replace Steam account ${conn.steamId} with this account?` : 'Confirm this is your Steam account to connect it to Loadkit.';
      out.note = `Verified Steam account: ${attempt.steamId}`;
      out.primary = { label: conn ? 'Replace Steam account' : 'Confirm Steam account', onPress: h.confirm };
      out.alt = { label: 'Cancel', onPress: h.cancel };
    } else out.statusLine = `This Steam sign-in link has ${attempt.status}. Cancel to start again.`;
    return out;
  }
  if (unavailable) {
    out.chip = { tone: 'danger', label: 'Problem' };
    out.statusLine = 'Could not check your Steam connection. Check your connection or sign in again, then retry.';
    if (s.hasApi) out.primary = { label: 'Retry connection check', variant: 'secondary', onPress: h.retry };
    return out;
  }
  if (!library) { out.statusLine = 'Checking Steam connection…'; return out; }
  if (notConfigured) { out.chip = { tone: 'neutral', label: 'Not available' }; out.statusLine = 'Steam connections are not available yet.'; return out; }

  if (!conn) {
    out.chip = { tone: 'neutral', label: 'Not connected' };
    out.statusLine = 'Connect Steam to browse owned games and guides before installing. Steam game details must be public to import your library.';
    if (library.configured) out.primary = { label: 'Connect Steam', onPress: h.start };
    return out;
  }
  out.chip = conn.status === 'ready' ? { tone: 'success', label: 'Connected' } : { tone: 'danger', label: 'Problem' };
  out.statusLine = `${library.games.length} owned games · Last refreshed ${conn.lastSyncedAt ? new Date(conn.lastSyncedAt).toLocaleString() : 'never'}`;
  out.notes.push(`Connected Steam account: ${conn.steamId}`);
  const notes: string[] = [];
  if (library.source === 'cache') notes.push('Showing a saved library. Ownership has not been checked again.');
  if (conn.status === 'unavailable') notes.push('Steam did not expose a current library. Check that your Steam game details are public, then retry. Your last successful library is kept.');
  if (conn.status === 'error') notes.push('Could not refresh the Steam library. Retry when the service is available. Your last successful library is kept.');
  if (notes.length) out.note = notes.join(' ');
  if (s.syncEnabled) out.primary = { label: 'Refresh library', onPress: h.refresh };
  if (library.configured) out.actions.push({ id: 'change', label: 'Change Steam account', onPress: h.start, detail: 'Sign in to a different Steam account. You confirm before anything is replaced.' });
  out.actions.push({ id: 'disconnect', label: 'Disconnect Steam', danger: true, onPress: h.disconnect, detail: 'Removes the Steam connection and its owned-games list from this account.' });
  return out;
}
