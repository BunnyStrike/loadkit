import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StatusChip, type StatusTone } from "./status-chip";

const TOKENS: Record<StatusTone, string> = {
  success: "--rig-great",
  accent: "--rig-accent",
  info: "--rig-info",
  warn: "--rig-warn",
  danger: "--rig-danger",
  neutral: "--rig-muted",
};

describe("StatusChip", () => {
  it("references each tone's token", () => {
    for (const [tone, token] of Object.entries(TOKENS)) {
      expect(renderToStaticMarkup(<StatusChip tone={tone as StatusTone}>x</StatusChip>)).toContain(token);
    }
  });

  it("sits neutral on the chip surface", () => {
    expect(renderToStaticMarkup(<StatusChip tone="neutral">x</StatusChip>)).toContain("--rig-chip");
  });

  it("sizes in em so it scales with density", () => {
    const html = renderToStaticMarkup(<StatusChip tone="info">x</StatusChip>);
    expect(html).not.toMatch(/h-6|text-\[11\.5px\]/);
    expect(html).toContain("h-[1.75em]");
  });

  it("hides the dot from assistive tech and shows the label", () => {
    const html = renderToStaticMarkup(<StatusChip tone="success">Running</StatusChip>);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("Running");
  });

  it("appends className and is not a button", () => {
    const html = renderToStaticMarkup(<StatusChip tone="warn" className="x-extra">x</StatusChip>);
    expect(html).toContain("x-extra");
    expect(html).not.toContain("<button");
  });
});
