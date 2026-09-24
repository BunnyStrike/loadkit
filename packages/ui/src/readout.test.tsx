import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CAPPED as CAPPED_FROM_INDEX } from "./index";
import { RigReadoutCard, formatFps, shortHash, verdictFor, type ReadoutMeasurement } from "./readout";

const CAPPED = CAPPED_FROM_INDEX;
const M: ReadoutMeasurement = {
  fpsAvg: 74.2, fps1Low: 58.4, frametimeP50Ms: 13.46, frameCapHz: null, passes: 3,
  settings: "High · 2560×1440 · FSR Quality", date: "Sep 18, 2026", provenance: "Sealed rigbench run",
  hash: "a3f9e1b2c4d5e6f7a8b9c21",
};
const html = (m: Partial<ReadoutMeasurement> = {}) =>
  renderToStaticMarkup(<RigReadoutCard title="On this rig" state={{ kind: "measured", measurement: { ...M, ...m } }} />);
/** Visible text only: tags stripped, aria-hidden spans (the bar's axis ticks) removed first. */
const text = (h: string) => h.replace(/<div aria-hidden="true"[^>]*>(<span>[^<]*<\/span>)+<\/div>/g, "").replace(/<[^>]+>/g, "|");

describe("verdictFor", () => {
  it("uses the shared bands: 60+ great, 30 to 60 playable, under 30 rough", () => {
    expect(verdictFor(60).label).toBe("Great");
    expect(verdictFor(59.9).label).toBe("Playable");
    expect(verdictFor(30).label).toBe("Playable");
    expect(verdictFor(29.9).label).toBe("Rough");
  });
});

describe("formatting", () => {
  it("rounds fps sensibly and shortens hashes", () => {
    expect(formatFps(118.4)).toBe("118");
    expect(formatFps(74.6)).toBe("75");
    expect(formatFps(8.25)).toBe("8.3");
    expect(shortHash("a3f9e1b2c4d5e6f7a8b9c21")).toBe("a3f9…c21");
    expect(shortHash("short")).toBe("short");
  });
});

describe("RigReadoutCard", () => {
  it("shows the stats, verdict and provenance", () => {
    const out = text(html());
    for (const part of ["74", "58", "13.5", "Great", "High · 2560×1440 · FSR Quality", "Sealed rigbench run · Sep 18, 2026 · ", "a3f9…c21"]) {
      expect(out).toContain(part);
    }
    expect(out).not.toContain("counts as verified");
  });

  it("leaves out a stat the source never records, rather than showing it empty", () => {
    const out = text(html({ frametimeP50Ms: undefined }));
    expect(out).not.toContain("frametime");
    expect(html({ frametimeP50Ms: undefined })).toContain("grid-cols-2");
  });

  it("shows n/a, never 0, for figures it has but can't use", () => {
    const out = text(html({ fps1Low: null, frametimeP50Ms: null }));
    expect(out.match(/\|n\/a\|/g)).toHaveLength(2);
    expect(out).not.toMatch(/\|0\|/);
  });

  it("puts caveats next to the numbers", () => {
    const out = text(html({ frameCapHz: 60, passes: 1, rejected: 2 }));
    expect(out).toContain("Capped at 60 Hz: this measures the display, not the rig.");
    expect(out).toContain("1 pass. It takes 3 before a result counts as verified.");
    expect(out).toContain("2 runs failed an integrity check and were left out.");
  });

  it("labels a capped result: at least N, a neutral Capped chip, and the display caveat", () => {
    const out = html({ fpsAvg: 59.99, frameCapHz: 59.99 });
    expect(out).toContain("Capped");
    expect(out).not.toContain("Great");
    expect(out).not.toContain("Playable");
    expect(text(out)).toContain("at least");
    expect(out).toContain("Capped at 60 Hz: this measures the display, not the rig.");
  });

  it("describes a capped result's bar as at least N, never an average", () => {
    const out = html({ fpsAvg: 59.99, frameCapHz: 59.99 });
    expect(out).toContain('aria-label="at least 60 fps (capped) on a scale to 144"');
    expect(out).not.toContain("fps average");
    expect(html()).toContain('aria-label="74 fps average on a scale to 144"');
  });

  it("exports the neutral Capped verdict for other surfaces to reuse", () => {
    expect(CAPPED).toEqual({ label: "Capped", tone: "capped" });
  });

  it("links to the source when given one", () => {
    const out = html({ provenanceLink: { href: "https://cdn/bundle.tar", label: "View bundle" } });
    expect(out).toContain('href="https://cdn/bundle.tar"');
    expect(out).toContain("View bundle");
  });

  it("says so when untested, with the caller's action", () => {
    const out = renderToStaticMarkup(
      <RigReadoutCard title="On this rig" state={{ kind: "untested", message: "Not benchmarked on this machine yet." }}
        action={<button type="button">Run a benchmark</button>} />,
    );
    expect(out).toContain("Untested");
    expect(out).toContain("Not benchmarked on this machine yet.");
    expect(out).toContain("Run a benchmark");
  });

  it("shows the caller's action under measured numbers too (LoadKit's Run again)", () => {
    const out = renderToStaticMarkup(
      <RigReadoutCard title="On this rig" state={{ kind: "measured", measurement: M }}
        action={<button type="button">Run again</button>} />,
    );
    expect(out).toContain("Run again");
    expect(out.indexOf("Run again")).toBeGreaterThan(out.indexOf("Sealed rigbench run"));
  });

  it("uses the requested heading level", () => {
    expect(renderToStaticMarkup(<RigReadoutCard title="On Steam Deck" headingLevel={3} state={{ kind: "loading" }} />)).toContain("<h3");
  });
});

describe("RigReadoutCard options", () => {
  // CouchRig shows two decimals everywhere; its card must match its tables.
  it("formats fps with the app's own formatter when given one", () => {
    const out = renderToStaticMarkup(
      <RigReadoutCard title="On Steam Deck" state={{ kind: "measured", measurement: M }} formatFps={(n) => String(Math.round(n * 100) / 100)} />,
    );
    expect(out).toContain(">74.2<");
    expect(out).toContain(">58.4<");
  });

  it("says Unknown, not Untested, when it couldn't check", () => {
    const out = renderToStaticMarkup(<RigReadoutCard title="On this rig" state={{ kind: "unavailable", message: "Couldn't check right now." }} />);
    expect(out).toContain("Unknown");
    expect(out).not.toContain("Untested");
    expect(out).toContain("Couldn&#x27;t check right now.");
  });
});

describe("RigReadoutCard compact", () => {
  it("drops the bar, frametime and settings but keeps caveats and provenance", () => {
    const out = renderToStaticMarkup(
      <RigReadoutCard title="On this rig" variant="compact" state={{ kind: "measured", measurement: { ...M, frameCapHz: 60, passes: 1 } }} />,
    );
    expect(out).not.toContain('role="img"');
    expect(out).not.toContain("frametime");
    expect(out).not.toContain("High · 2560×1440");
    expect(out).toContain("Capped at 60 Hz");
    expect(out).toContain("1 pass.");
    expect(out).toContain("Sealed rigbench run · Sep 18, 2026");
  });
});
