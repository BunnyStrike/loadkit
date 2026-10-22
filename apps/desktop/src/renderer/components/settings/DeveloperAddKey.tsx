import { useEffect, useRef, useState } from 'react';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { DeveloperStatus, LoadkitApi } from '@shared/types';
import { FocusButton } from '../FocusButton';
import { QrCode } from '../QrCode';
import { FirewallNote, KeyFolderProblems } from './DeveloperNotes';

export const ADDKEY_DONE_FOCUS_KEY = 'developer-addkey-done';
export const ADDKEY_ACCEPT_FOCUS_KEY = 'developer-addkey-accept';
export const ADDKEY_REJECT_FOCUS_KEY = 'developer-addkey-reject';
export const ADDKEY_RETRY_FOCUS_KEY = 'developer-addkey-retry';

type Api = LoadkitApi['developer'];
const START_GRACE_MS = 3000;

const formatCode = (c: string) => (c.length === 6 ? `${c.slice(0, 3)} ${c.slice(3)}` : c);

function closedMessage(closed: NonNullable<DeveloperStatus['pairingClosed']>): string | null {
  switch (closed.reason) {
    case 'too-many-codes': return 'Too many wrong codes. The page is closed.';
    case 'timeout': return 'The page timed out.';
    case 'error': return closed.error || 'The page could not start.';
    case 'confirmed': return 'Key added.';
    case 'cancelled': return 'The page closed.';
  }
}

/** The add-a-key screen. The parent starts pairing when the person presses "Add a key"; this screen
 *  never starts it by itself, and closing the page is its unmount cleanup, so any way out of the
 *  screen (Done, another section, Hide) stops it. */
export function DeveloperAddKey({ status, api, onDone }: { status: DeveloperStatus; api: Api; onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const pairing = status.pairing;
  const pending = pairing?.pendingKey;
  // Pairing gone with no reason (or cancelled, e.g. access timed out) still ends the wait: after a short grace for the
  // first status to arrive, say so with Try again instead of "Starting the page…" forever.
  const [waited, setWaited] = useState(false);
  useEffect(() => { const t = setTimeout(() => setWaited(true), START_GRACE_MS); return () => clearTimeout(t); }, []);
  const closed: DeveloperStatus['pairingClosed'] = pairing ? undefined
    : status.pairingClosed ?? (waited ? { reason: 'cancelled' } : undefined);

  useEffect(() => () => { void api.stopPairing(); }, [api]);
  useEffect(() => { setFocus(ADDKEY_DONE_FOCUS_KEY); }, []);

  // Fingerprint to confirm: the safer answer (Not mine) holds focus, never the accept.
  const pendingFingerprint = pending?.fingerprint;
  // If the panel goes away without a press (page closed, access off), focus must not be left on a dead control.
  const hadPending = useRef(false);
  useEffect(() => {
    if (pendingFingerprint) setFocus(ADDKEY_REJECT_FOCUS_KEY);
    else if (hadPending.current) setFocus(ADDKEY_DONE_FOCUS_KEY);
    hadPending.current = !!pendingFingerprint;
  }, [pendingFingerprint]);

  const answer = (accept: boolean) => {
    setError(null);
    setFocus(ADDKEY_DONE_FOCUS_KEY);
    void api.confirmPairedKey(accept).then((r) => { if (!r.ok) setError(r.error); }).catch(() => setError('Could not reach Loadkit.'));
  };
  const tryAgain = () => {
    setError(null);
    void api.startPairing().then((r) => { if (r.ok) setFocus(ADDKEY_DONE_FOCUS_KEY); else setError(r.error); }).catch(() => setError('Could not reach Loadkit.'));
  };

  return (
    <section aria-label="Add a key" className="rounded-tile border border-line bg-surface/80 p-5">
      <h2 className="font-display text-[0.95em] font-semibold uppercase tracking-wider text-fg">Add a key</h2>

      {pairing && !pending && (
        <div className="mt-3 flex flex-wrap items-start gap-5">
          <QrCode text={pairing.url} alt="QR code to open the key page on your computer" />
          <div className="min-w-0 text-[0.85em]">
            <p className="text-muted">On your computer, open this page and paste your public key:</p>
            <p data-testid="developer-pairing-url" className="mt-1 break-all font-mono text-fg">{pairing.url}</p>
            <p className="mt-3 text-muted">Code</p>
            <p data-testid="developer-pairing-code" className="font-mono text-[1.6em] font-semibold tracking-widest text-fg">{formatCode(pairing.code)}</p>
          </div>
        </div>
      )}
      {pairing?.firewallBlocked && <FirewallNote command={pairing.firewallCommand} />}

      {pending && (
        <div data-testid="developer-pending-key" className="mt-3 text-[0.85em]">
          <p className="text-muted">Your computer sent this key. Only add it if it is yours.</p>
          <dl className="mt-2 space-y-1">
            <div><dt className="inline text-muted">Type: </dt><dd className="inline font-mono text-fg">{pending.type}</dd></div>
            <div><dt className="inline text-muted">Comment: </dt><dd className="inline break-all font-mono text-fg">{pending.comment}</dd></div>
            <div><dt className="inline text-muted">Fingerprint: </dt><dd className="inline break-all font-mono text-fg">{pending.fingerprint}</dd></div>
          </dl>
          <div className="mt-3 flex flex-wrap gap-3">
            <FocusButton focusKey={ADDKEY_ACCEPT_FOCUS_KEY} scrollOnFocus onPress={() => answer(true)}>This is my key</FocusButton>
            <FocusButton focusKey={ADDKEY_REJECT_FOCUS_KEY} scrollOnFocus variant="ghost" onPress={() => answer(false)}>Not mine</FocusButton>
          </div>
        </div>
      )}

      {!pairing && !closed && !error && <p className="mt-3 text-[0.85em] text-muted">Starting the page…</p>}
      {closed && (
        <div className="mt-3 text-[0.85em]">
          <p data-testid="developer-pairing-closed" className="text-fg">{closedMessage(closed)}</p>
          {closed.reason !== 'confirmed' && (
            <div className="mt-2"><FocusButton focusKey={ADDKEY_RETRY_FOCUS_KEY} scrollOnFocus onPress={tryAgain}>Try again</FocusButton></div>
          )}
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-[0.82em] text-danger">{error}</p>}
      <KeyFolderProblems problems={status.keyFolderProblems} />

      <div className="mt-4">
        <FocusButton focusKey={ADDKEY_DONE_FOCUS_KEY} scrollOnFocus variant="ghost" onPress={onDone}>Done</FocusButton>
      </div>
    </section>
  );
}
