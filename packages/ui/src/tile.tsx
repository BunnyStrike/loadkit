import type { ReactNode } from "react";

/**
 * The visual face of a game tile: art, a scrim, the title and optional corner slots. Deliberately
 * NOT interactive. Each app wraps it in its own control (LoadKit: a controller-focusable button
 * with the focus glow; CouchRig: a link), so this stays a plain presentational layer that renders
 * the same on a server and in Electron.
 *
 * `art` fills the frame; pass a CoverArt (or LoadKit's MotionArt, which layers video over one)
 * with `h-full w-full`. Title text sits on the art, so it's always light over a dark ink scrim,
 * whatever the app's face.
 */
export function GameTileFace({ title, subtitle, art, topLeft, topRight, shape = "portrait", className = "" }: {
  title: string;
  subtitle?: ReactNode;
  art: ReactNode;
  topLeft?: ReactNode;
  topRight?: ReactNode;
  /** portrait = 2:3 cover tile; wide = 16:9 featured/card tile with larger type. */
  shape?: "portrait" | "wide";
  className?: string;
}) {
  const wide = shape === "wide";
  return (
    <div className={`relative w-full ${wide ? "aspect-video" : "aspect-[2/3]"} ${className}`}>
      {art}
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-rig-ink/95 via-rig-ink/35 to-transparent" />
      {topLeft ? <div className="absolute left-2 top-2">{topLeft}</div> : null}
      {topRight ? <div className="absolute right-2 top-2">{topRight}</div> : null}
      <div className={`absolute inset-x-0 bottom-0 ${wide ? "p-4" : "p-2.5"}`}>
        <div className={`truncate font-rig-display font-semibold leading-tight text-white ${wide ? "text-[1.35em]" : "text-[0.92em]"}`}>
          {title}
        </div>
        {subtitle ? (
          <div className={`truncate text-white/70 ${wide ? "text-[0.85em]" : "text-[0.72em]"}`}>{subtitle}</div>
        ) : null}
      </div>
    </div>
  );
}
