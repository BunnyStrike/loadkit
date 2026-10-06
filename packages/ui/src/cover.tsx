import type { ReactEventHandler } from "react";

/**
 * A game's cover: the real image when there is one, over a generated cover that always renders
 * underneath. The generated cover is a solid deep field whose hue is hashed from the title (so
 * a title always gets the same colour, in every app and on every screen) with an oversized
 * monogram cropped off the top-right corner. Top-right because tiles darken their bottom edge
 * and set the title there; a monogram at the bottom would be buried under that scrim.
 *
 * No hooks, so it renders as a server component. An app that wants to react to a broken image
 * (LoadKit retries when the URL changes) keeps that state itself and passes `onError`.
 */

/** Deterministic hue for a title. Same algorithm LoadKit shipped, so existing covers keep
 *  their colour. */
export function coverHue(name: string): number {
  return [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
}

/** One letter per word for a multi-word title ("Amazon Luna" -> AL); the first two letters of
 *  a single word ("Crunchyroll" -> CR). A grid of lone letters reads as broken rendering, not
 *  as a deliberate fallback. */
export function coverInitials(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  const first = words[0] ?? "";
  return (words.length === 1 ? first.slice(0, 2) : words.map((w) => w[0]).join("").slice(0, 2)).toUpperCase() || "?";
}

export function CoverArt({ name, src, alt = "", className = "", onError }: {
  name: string;
  /** The real image, if any. Absent: the generated cover shows alone. */
  src?: string | null;
  /** Empty by default: inside a tile the title is already the accessible name. */
  alt?: string;
  className?: string;
  onError?: ReactEventHandler<HTMLImageElement>;
}) {
  const initials = coverInitials(name);
  return (
    <div
      className={`relative overflow-hidden ${className}`}
      // `containerType: size` lets the monogram size itself off this box (cqi/cqb), so it reads
      // the same on a thumbnail, a TV tile and a 16:9 card. Callers must give the box a definite
      // size (aspect-ratio + width, or absolute insets), which size containment requires.
      style={{ background: `hsl(${coverHue(name)} 46% 21%)`, containerType: "size" }}
    >
      <span aria-hidden="true" className="pointer-events-none absolute font-rig-display font-bold leading-[0.8] text-white/[0.13]"
        style={{
          right: "-0.06em", top: "-0.1em", letterSpacing: "-0.04em",
          // A lone letter can run larger than a pair and still stay mostly inside the box.
          fontSize: initials.length === 1 ? "min(118cqi, 86cqb)" : "min(74cqi, 86cqb)",
        }}>
        {initials}
      </span>
      {src ? (
        <img src={src} alt={alt} role={alt ? undefined : "presentation"} loading="lazy" decoding="async"
          referrerPolicy="no-referrer" onError={onError} className="absolute inset-0 h-full w-full object-cover" />
      ) : null}
    </div>
  );
}
