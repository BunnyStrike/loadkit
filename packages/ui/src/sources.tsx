import { isSafeHttpUrl } from "./url";

/**
 * Where a benchmark number came from, and how it was captured: the two provenance badges that
 * sit next to every fps figure in the Rig apps. Styled with rig-* tokens (theme.css) so each app
 * draws them in its own face.
 */

/** One benchmark's OWN provenance tier. Never derive a row's badge from anything broader (in
 *  CouchRig, a build's `verification`): a verified build can still carry a `modeled`,
 *  `community` or someone else's `published-review` number, and each row must speak for itself. */
export type BenchmarkSource = "verified" | "community" | "modeled" | "published-review";

export interface BadgeCopy {
  label: string;
  title: string;
  className: string;
}

/** The label, tooltip and style for a source tier. `measuredBy` names who ran a `verified`
 *  measurement ("CouchRig"), so the claim on the badge says exactly who is making it. Pure, so
 *  the mapping is testable without rendering. */
export function benchmarkSourceCopy(source: BenchmarkSource, measuredBy = "us"): BadgeCopy {
  switch (source) {
    case "verified":
      return {
        label: "Verified",
        title: `Measured by ${measuredBy} on the named machine. See the recorded test details.`,
        className: "bg-rig-accent text-rig-accent-ink",
      };
    case "community":
      return {
        label: "Community",
        title: "Reported by a reader. Not independently verified.",
        className: "bg-rig-chip text-rig-fg",
      };
    case "modeled":
      // An invented number must never wear a lab coat: "Estimated", never "Verified".
      return { label: "Estimated", title: "Modeled, not measured.", className: "bg-rig-chip text-rig-muted" };
    case "published-review":
      return {
        label: "Published review",
        title: "Measured by a published review, not by us. Click to view the source.",
        className: "bg-rig-chip text-rig-fg underline",
      };
  }
}

/** Whether a tier is an actual measurement, by us or by a cited review. Only those earn a
 *  performance verdict ("Great", "Playable" …): a verdict on a reader's unverified report or a
 *  modeled estimate would dress a guess up as a finding. */
export function isMeasuredSource(source: BenchmarkSource): boolean {
  return source === "verified" || source === "published-review";
}

const BADGE = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium";

/** Renders next to a benchmark's fps number. A `published-review` result links to `sourceUrl` so
 *  the reader can check the claim (the point of citing someone else's measurement), but only once
 *  the URL passes isSafeHttpUrl: sourceUrl is free text and React does not block `javascript:` or
 *  `data:` hrefs. Anything else renders as the plain, unlinked badge. */
export function BenchmarkSourceBadge({ source, sourceUrl, measuredBy }: {
  source: BenchmarkSource;
  sourceUrl?: string | null;
  measuredBy?: string;
}) {
  const { label, title, className } = benchmarkSourceCopy(source, measuredBy);
  if (source === "published-review" && sourceUrl && isSafeHttpUrl(sourceUrl)) {
    return (
      <a href={sourceUrl} target="_blank" rel="noreferrer" title={title} className={`${BADGE} ${className}`}>
        {label}
      </a>
    );
  }
  return <span title={title} className={`${BADGE} ${className}`}>{label}</span>;
}

/** How a measured number was captured, strongest to weakest: the game's own built-in benchmark,
 *  a rigbench-scripted run, or a fixed-route / hand capture. */
export type CaptureSource = "benchmark" | "runner" | "imported";

/** Absent or unknown reads as "imported", never "benchmark", so older rows never masquerade as
 *  built-in benchmarks. */
export function normalizeCaptureSource(v: unknown): CaptureSource {
  return v === "benchmark" || v === "runner" ? v : "imported";
}

const CAPTURE_SOURCE_COPY: Record<CaptureSource, BadgeCopy> = {
  benchmark: {
    label: "built-in benchmark",
    title: "Captured with the game's own built-in benchmark - the strongest, most repeatable evidence.",
    className: "border-rig-accent/40 text-rig-fg",
  },
  runner: {
    label: "scripted",
    title: "A rigbench-scripted run - automated, repeatable capture.",
    className: "border-rig-line text-rig-muted",
  },
  imported: {
    label: "fixed-route",
    title:
      "A fixed-route / hand MangoHud capture, not the game's own benchmark - weaker evidence, harder to reproduce exactly.",
    className: "border-rig-line text-rig-muted",
  },
};

export function captureSourceCopy(captureSource: unknown): BadgeCopy {
  return CAPTURE_SOURCE_COPY[normalizeCaptureSource(captureSource)];
}

/** Renders next to a measured benchmark's fps. Pass the row's stored capture source as-is
 *  (null or absent on older rows reads as "imported"). */
export function CaptureSourceBadge({ captureSource }: { captureSource?: unknown }) {
  const { label, title, className } = captureSourceCopy(captureSource);
  return (
    <span title={title} className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-normal ${className}`}>
      {label}
    </span>
  );
}
