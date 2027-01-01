import { describe, expect, it } from "vitest";
import { protocolTrustSuite } from "./protocol-trust-suite";

describe("recipe trust statement", () => protocolTrustSuite(it, expect));
