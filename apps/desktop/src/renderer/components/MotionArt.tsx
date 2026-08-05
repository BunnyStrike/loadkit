import { useEffect, useState } from 'react';
import { useAtomValue } from 'jotai';
import type { AssetKind, ResolvedAsset } from '@shared/types';
import { CoverArt } from './CoverArt';
import { motionEnabledAtom } from '../theme';

// Below this, motion is disabled unless the device is charging. A Deck's own low-battery UI
// warns around 20%, and decoding a looping webm is real, sustained GPU/CPU work — exactly the
// kind of background cost that shouldn't be spent once the device itself is telling the user
// power is getting tight. Charging is exempted because there's no battery to protect.
const LOW_BATTERY_THRESHOLD = 0.2;

function usePrefersReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() => {
    try {
      return window.matchMedia(query).matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    let mql: MediaQueryList;
    try {
      mql = window.matchMedia(query);
    } catch {
      return;
    }
    setReduced(mql.matches);
    const onChange = () => setReduced(mql.matches);
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, []);
  return reduced;
}

/** Fine unless proven otherwise: a missing/rejecting getBattery() must never silently disable
 *  the feature (Task brief, "Gating"), so the initial and error-path state is `true`. */
function useBatteryOk(): boolean {
  const [ok, setOk] = useState(true);
  useEffect(() => {
    if (typeof navigator === 'undefined' || typeof navigator.getBattery !== 'function') return;
    let cancelled = false;
    let battery: BatteryManager | undefined;
    const update = () => {
      if (!battery || cancelled) return;
      setOk(battery.charging || battery.level >= LOW_BATTERY_THRESHOLD);
    };
    navigator.getBattery()
      .then((b) => {
        if (cancelled) return;
        battery = b;
        update();
        battery.addEventListener('levelchange', update);
        battery.addEventListener('chargingchange', update);
      })
      .catch(() => {
        // Rejected — stay permissive (ok stays true).
      });
    return () => {
      cancelled = true;
      battery?.removeEventListener('levelchange', update);
      battery?.removeEventListener('chargingchange', update);
    };
  }, []);
  return ok;
}

/**
 * The still (via CoverArt, the single source of truth for that case) with a looping, muted webm
 * layered on top when every gate is open. Motion is an enhancement on a still, never a
 * replacement — CoverArt always renders underneath, so a video error/stall just drops back to
 * what was already there rather than leaving a black rectangle.
 *
 * `active` is the caller's job to get right (see FocusableTile.tsx / Detail.tsx): this
 * component does not itself decide whether it is "the" currently-focused element, only whether
 * to honor `active` given the other gates.
 */
export function MotionArt({ name, art, kind, active, className }: {
  name: string; art: Partial<Record<AssetKind, ResolvedAsset>>; kind: AssetKind;
  active: boolean; className?: string;
}) {
  const motionUrl = art[kind]?.motionUrl;
  const motionEnabled = useAtomValue(motionEnabledAtom);
  const reducedMotion = usePrefersReducedMotion();
  const batteryOk = useBatteryOk();
  const [failed, setFailed] = useState(false);

  const shouldPlay = Boolean(active && motionUrl && motionEnabled && !reducedMotion && batteryOk && !failed);

  return (
    <div className={`relative overflow-hidden ${className ?? ''}`}>
      <CoverArt name={name} art={art} kind={kind} className="absolute inset-0 h-full w-full" />
      {shouldPlay && (
        <video
          data-testid="motion"
          className="absolute inset-0 h-full w-full object-cover"
          autoPlay
          muted
          loop
          playsInline
          onError={() => setFailed(true)}
          onStalled={() => setFailed(true)}
        >
          <source src={motionUrl} type="video/webm" />
        </video>
      )}
    </div>
  );
}
