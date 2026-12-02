import { describe, expect, it } from "vitest";
import { protocol3Suite } from "./protocol3-suite";

// Runs the catalog protocol v3 conformance suite (golden bytes, signatures, tamper cases) in Node.
describe("catalog protocol v3", () => {
  protocol3Suite(it, expect);
});
