import { useEffect, useState } from 'react';

/** Whole minutes left until `endsAt`, rounded up so "1 min" shows until the very end. */
export const minutesLeft = (endsAt: number, now: number): number => Math.max(0, Math.ceil((endsAt - now) / 60_000));

/** A clock that re-renders its owner every `everyMs`, for countdown text. */
export function useNow(everyMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}
