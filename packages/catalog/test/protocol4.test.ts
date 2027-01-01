import { describe, expect, it } from "vitest";
import { protocol4Suite } from "./protocol4-suite";

describe("catalog protocol v4", () => {
  protocol4Suite(it, expect);
});
