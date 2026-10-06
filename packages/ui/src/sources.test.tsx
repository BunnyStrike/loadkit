import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  BenchmarkSourceBadge, CaptureSourceBadge, benchmarkSourceCopy, captureSourceCopy, isMeasuredSource, normalizeCaptureSource,
} from "./sources";
import { isSafeHttpUrl } from "./url";

// Each benchmark row renders provenance from ITS OWN source tier. Carried over from CouchRig's
// VerificationBadge tests when the badge moved here.
describe("benchmarkSourceCopy", () => {
  it("names who measured a verified number", () => {
    expect(benchmarkSourceCopy("verified", "CouchRig")).toMatchObject({ label: "Verified" });
    expect(benchmarkSourceCopy("verified", "CouchRig").title).toMatch(/measured by CouchRig/i);
    expect(benchmarkSourceCopy("verified").title).toMatch(/measured by us/i);
  });

  it("never lets a reader report, a model or someone else's review read as Verified", () => {
    expect(benchmarkSourceCopy("community").label).toBe("Community");
    expect(benchmarkSourceCopy("community").title).toMatch(/not independently verified/i);
    expect(benchmarkSourceCopy("modeled").label).toBe("Estimated");
    expect(benchmarkSourceCopy("published-review").label).toBe("Published review");
  });
});

describe("isMeasuredSource", () => {
  it("is true only for actual measurements, which alone earn a verdict", () => {
    expect(isMeasuredSource("verified")).toBe(true);
    expect(isMeasuredSource("published-review")).toBe(true);
    expect(isMeasuredSource("community")).toBe(false);
    expect(isMeasuredSource("modeled")).toBe(false);
  });
});

// sourceUrl is free text and React does not sanitize `javascript:` / `data:` hrefs, so a
// published-review badge must never render an unvalidated URL as a link.
describe("BenchmarkSourceBadge (XSS: an unsafe sourceUrl must never become an href)", () => {
  it("renders no anchor for a javascript: URL", () => {
    const html = renderToStaticMarkup(<BenchmarkSourceBadge source="published-review" sourceUrl="javascript:alert(document.cookie)" />);
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("href");
    expect(html).toContain("Published review");
  });

  it("renders no anchor for a data: URL", () => {
    const html = renderToStaticMarkup(<BenchmarkSourceBadge source="published-review" sourceUrl="data:text/html,<script>alert(1)</script>" />);
    expect(html).not.toContain("href");
  });

  it("links a valid https URL", () => {
    const html = renderToStaticMarkup(<BenchmarkSourceBadge source="published-review" sourceUrl="https://www.digitalfoundry.net/review" />);
    expect(html).toContain('href="https://www.digitalfoundry.net/review"');
  });

  it("never links a non-review tier, even with a URL", () => {
    expect(renderToStaticMarkup(<BenchmarkSourceBadge source="verified" sourceUrl="https://example.com" />)).not.toContain("href");
  });
});

describe("isSafeHttpUrl", () => {
  it("accepts only http and https", () => {
    expect(isSafeHttpUrl("https://example.com")).toBe(true);
    expect(isSafeHttpUrl("http://example.com")).toBe(true);
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "//example.com", "not a url", ""]) {
      expect(isSafeHttpUrl(bad)).toBe(false);
    }
  });
});

describe("capture source", () => {
  it("reads absent or unknown as imported, never as a built-in benchmark", () => {
    expect(normalizeCaptureSource(undefined)).toBe("imported");
    expect(normalizeCaptureSource("something-new")).toBe("imported");
    expect(normalizeCaptureSource("benchmark")).toBe("benchmark");
    expect(captureSourceCopy(null).label).toBe("fixed-route");
  });

  it("renders the badge with its explanation", () => {
    const html = renderToStaticMarkup(<CaptureSourceBadge captureSource="runner" />);
    expect(html).toContain("scripted");
    expect(html).toContain("rigbench-scripted run");
  });
});
