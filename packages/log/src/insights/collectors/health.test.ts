import { describe, expect, it, vi } from "vitest";
import { checkReachability, collectOpsHealth } from "./health";

describe("checkReachability (caddy-routed)", () => {
  it("reachable + latency on a 2xx, dialing proxyHost with the domain", async () => {
    let t = 1000;
    const nowMs = () => (t += 30);
    const probe = vi.fn(async () => 200);
    const r = await checkReachability({ domain: "halfdeadco.com", proxyHost: "caddy", nowMs, probe });
    expect(r.reachable).toBe(true);
    expect(r.status).toBe(200);
    expect(r.latencyMs).toBe(30);
    expect(probe).toHaveBeenCalledWith("halfdeadco.com", "caddy", expect.any(Number));
  });

  it("treats a 3xx redirect as reachable (status < 400)", async () => {
    const r = await checkReachability({ domain: "d", probe: async () => 308 });
    expect(r.reachable).toBe(true);
    expect(r.status).toBe(308);
  });

  it("treats 4xx/5xx as unreachable", async () => {
    expect((await checkReachability({ domain: "d", probe: async () => 404 })).reachable).toBe(false);
    expect((await checkReachability({ domain: "d", probe: async () => 502 })).reachable).toBe(false);
  });

  it("unreachable (never throws) when the probe rejects", async () => {
    const r = await checkReachability({ domain: "d", probe: async () => { throw new Error("EPROTO"); } });
    expect(r.reachable).toBe(false);
    expect(r.error).toContain("EPROTO");
  });
});

describe("collectOpsHealth (via proxy)", () => {
  const notAfter = new Date("2026-07-31T00:00:00.000Z");
  const now = () => new Date("2026-07-01T00:00:00.000Z").getTime();

  it("aggregates reachability, TLS days-to-expiry, and DNS", async () => {
    const health = await collectOpsHealth({
      domain: "halfdeadco.com",
      proxyHost: "caddy",
      deps: { probe: vi.fn(async () => 200), tlsProbe: vi.fn(async () => notAfter), resolve4: vi.fn(async () => ["45.32.134.125"]), nowMs: now },
    });
    expect(health.reachability.reachable).toBe(true);
    expect(health.tls.daysToExpiry).toBe(30);
    expect(health.dns.resolves).toBe(true);
  });

  it("passes (domain, proxyHost) to the tls probe", async () => {
    const tlsSpy = vi.fn(async () => notAfter);
    await collectOpsHealth({
      domain: "devengaged.com",
      proxyHost: "caddy",
      deps: { probe: async () => 200, tlsProbe: tlsSpy, resolve4: async () => ["1.2.3.4"], nowMs: now },
    });
    expect(tlsSpy).toHaveBeenCalledWith("devengaged.com", "caddy");
  });

  it("degrades each probe independently on failure", async () => {
    const health = await collectOpsHealth({
      domain: "down.example",
      deps: {
        probe: async () => { throw new Error("no route"); },
        tlsProbe: async () => { throw new Error("handshake failed"); },
        resolve4: async () => { throw new Error("NXDOMAIN"); },
      },
    });
    expect(health.reachability.reachable).toBe(false);
    expect(health.tls.daysToExpiry).toBeNull();
    expect(health.dns.resolves).toBe(false);
  });
});
