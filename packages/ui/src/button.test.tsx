import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button, buttonClasses } from "./button";

describe("buttonClasses", () => {
  it("defaults to the secondary chip look", () => {
    const c = buttonClasses({});
    expect(c).toContain("--rig-chip");
    expect(c).not.toContain("--rig-accent");
  });

  it("primary uses the accent and its ink", () => {
    const c = buttonClasses({ variant: "primary" });
    expect(c).toContain("--rig-accent");
    expect(c).toContain("--rig-accent-ink");
  });

  it("danger references the danger token", () => {
    expect(buttonClasses({ variant: "danger" })).toContain("--rig-danger");
  });

  it("lg has a 44px touch target; md does not", () => {
    expect(buttonClasses({ size: "lg" })).toContain("min-h-11");
    expect(buttonClasses({ size: "md" })).not.toContain("min-h-11");
  });

  it("appends className last", () => {
    expect(buttonClasses({ className: "x-extra" }).endsWith(" x-extra")).toBe(true);
  });
});

describe("Button", () => {
  it("defaults type to button and keeps an explicit type", () => {
    expect(renderToStaticMarkup(<Button>Go</Button>)).toContain('type="button"');
    expect(renderToStaticMarkup(<Button type="submit">Go</Button>)).toContain('type="submit"');
  });

  it("is a forwardRef component named Button", () => {
    expect(Button.displayName).toBe("Button");
    expect(typeof Button).toBe("object");
  });
});
