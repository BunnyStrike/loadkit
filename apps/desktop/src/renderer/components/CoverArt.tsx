import { useState } from 'react';

/**
 * Cover image with a deterministic gradient + initials fallback, so a catalog
 * entry whose cover asset is missing (all seed entries today) still renders as an
 * intentional tile rather than a blank box. The real image layers on top when it
 * loads; onError reveals the fallback.
 */
export function CoverArt({ name, src, className }: { name: string; src?: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const initials =
    name
      .split(/\s+/)
      .map((w) => w[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || '?';
  return (
    <div
      className={`relative overflow-hidden ${className ?? ''}`}
      style={{ background: `linear-gradient(140deg, hsl(${hue} 52% 34%), hsl(${(hue + 40) % 360} 58% 16%))` }}
      aria-hidden
    >
      <span className="absolute inset-0 grid place-items-center font-bold text-white/85"
        style={{ fontSize: 'clamp(1.5rem, 22%, 3rem)' }}>
        {initials}
      </span>
      {src && !failed && (
        <img src={src} alt="" onError={() => setFailed(true)}
          className="absolute inset-0 h-full w-full object-cover" />
      )}
    </div>
  );
}
