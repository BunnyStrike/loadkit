import { useEffect, useState } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import QRCode from 'qrcode';
import type { Session } from '@shared/types';
import { useDeviceLogin } from '../lib/use-device-login';

const formatCode = (c: string) => (c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c);

/** Steam-style "scan to sign in" panel shown beside the Login form. Not focusable
 *  itself (nothing to press) except the Retry button when phone sign-in is unavailable. */
export function PhoneSignIn({ onAuthed }: { onAuthed: (s: Session) => void }) {
  const { state, retry } = useDeviceLogin(onAuthed);
  // Keyed by the url it was generated for, not just its data, so a stale QR from the previous
  // code never flashes under a newer `url` while the fresh one is still being drawn — and so the
  // effect never needs an unconditional `setQr(null)` at its top, which react-hooks/set-state-in-effect
  // flags as a synchronous setState that can cascade (https://react.dev/learn/you-might-not-need-an-effect).
  const [qr, setQr] = useState<{ url: string; data: string } | null>(null);
  const url = state.phase === 'ready' ? state.url : null;

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    void QRCode.toDataURL(url, { width: 240, margin: 2 }).then((d) => { if (!cancelled) setQr({ url, data: d }); }).catch(() => {});
    return () => { cancelled = true; };
  }, [url]);

  const qrSrc = qr && qr.url === url ? qr.data : null;

  return (
    <section aria-label="Sign in with your phone" className="flex flex-col items-center gap-3 rounded-tile border border-line bg-surface/80 p-5 text-center">
      <h2 className="font-display text-[0.95em] font-semibold text-fg">Sign in with your phone</h2>
      {state.phase === 'ready' && <>
        <div className="flex h-[240px] w-[240px] items-center justify-center rounded-sm2 bg-white">
          {qrSrc && <img src={qrSrc} alt="QR code to sign in with your phone" width={240} height={240} />}
        </div>
        <p className="text-[0.82em] text-muted">Scan with your phone's camera</p>
        <p data-testid="phone-code" className="font-mono text-[1.1em] font-semibold tracking-widest text-fg">{formatCode(state.userCode)}</p>
      </>}
      {state.phase === 'loading' && <p className="text-[0.82em] text-muted">Getting a code…</p>}
      {state.phase === 'denied' && <p className="text-[0.82em] text-muted">Request denied. Getting a new code…</p>}
      {state.phase === 'approved' && <p className="text-[0.82em] text-fg">Signed in.</p>}
      {state.phase === 'unavailable' && <>
        <p className="text-[0.82em] text-muted">Phone sign-in unavailable</p>
        <RetryBtn onPress={retry} />
      </>}
    </section>
  );
}

function RetryBtn({ onPress }: { onPress: () => void }) {
  const { ref, focused } = useFocusable({ onEnterPress: onPress });
  return (
    <button ref={ref} type="button" data-testid="phone-retry" onClick={onPress}
      className={`focus-ring rounded-sm2 border border-line-strong bg-surface px-4 py-2 font-display text-[0.78em] font-semibold uppercase tracking-wide text-fg hover:bg-surface-2 ${focused ? 'is-focused' : ''}`}>
      Retry
    </button>
  );
}
