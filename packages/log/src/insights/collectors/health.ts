import { connect } from "node:tls";
import { request } from "node:https";
import { resolve4 as dnsResolve4 } from "node:dns/promises";

export interface Reachability {
  reachable: boolean;
  status?: number;
  latencyMs?: number;
  error?: string;
}

/**
 * GET through the caddy proxy with SNI + Host = domain; resolve the HTTP status.
 * The dashboard is co-located on the box, so it can't hit the app's public IP
 * (hairpin) — it reaches the `caddy` container on the internal docker net, which
 * terminates TLS and routes to the app (static or container).
 */
export function httpsProbe(domain: string, proxyHost: string, timeoutMs: number): Promise<number> {
  return new Promise<number>((resolvePromise, reject) => {
    const req = request(
      { host: proxyHost, port: 443, servername: domain, method: "GET", path: "/", headers: { Host: domain }, timeout: timeoutMs },
      (res) => {
        res.resume(); // drain
        resolvePromise(res.statusCode ?? 0);
      },
    );
    req.on("timeout", () => { req.destroy(new Error("reach timeout")); });
    req.on("error", reject);
    req.end();
  });
}

export async function checkReachability(opts: {
  domain: string;
  proxyHost?: string;
  timeoutMs?: number;
  nowMs?: () => number;
  probe?: (domain: string, proxyHost: string, timeoutMs: number) => Promise<number>;
}): Promise<Reachability> {
  const { domain, proxyHost = "caddy", timeoutMs = 5000, nowMs = () => Date.now(), probe = httpsProbe } = opts;
  const start = nowMs();
  try {
    const status = await probe(domain, proxyHost, timeoutMs);
    // ANSWERED, not "answered the way I like". A 404 means the server accepted the connection,
    // completed the request and replied — it is up. Treating 4xx as down marked `lfs` (a Git LFS
    // endpoint) and `convene-cms` (a Payload API root) permanently DOWN for legitimately having
    // nothing at `/`, and an ops brief that is wrong about three of its four alarms stops being
    // read.
    //
    // 5xx STAYS down, and that is the case worth keeping: Caddy answers 502/503 when a container
    // is stopped, which is the failure this alert exists to catch.
    //
    // Widening past 4xx does NOT hide a missing app, which was the obvious worry. Measured through
    // this probe's own path on 2026-09-05: an app with no container at all (`assets`) fails the
    // CONNECTION and lands in the catch below as unreachable — it does not 404. Healthy apps
    // answered 307 (insights) and 404 (lfs, convene-cms).
    return { reachable: status >= 100 && status < 500, status, latencyMs: nowMs() - start };
  } catch (err) {
    return { reachable: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** TLS handshake to proxyHost:443 with servername=domain; resolve the peer cert notAfter. */
export function tlsProbe(domain: string, proxyHost = "caddy"): Promise<Date> {
  return new Promise<Date>((resolvePromise, reject) => {
    const socket = connect({ host: proxyHost, port: 443, servername: domain, timeout: 5000 }, () => {
      const cert = socket.getPeerCertificate();
      socket.end();
      if (!cert || !cert.valid_to) return reject(new Error("no certificate"));
      resolvePromise(new Date(cert.valid_to));
    });
    socket.on("timeout", () => { socket.removeAllListeners("error"); socket.destroy(); reject(new Error("tls timeout")); });
    socket.on("error", reject);
  });
}

export interface OpsDeps {
  probe?: (domain: string, proxyHost: string, timeoutMs: number) => Promise<number>;
  tlsProbe?: (domain: string, proxyHost: string) => Promise<Date>;
  resolve4?: (host: string) => Promise<string[]>;
  nowMs?: () => number;
}

export interface OpsHealth {
  reachability: Reachability;
  tls: { daysToExpiry: number | null; error?: string };
  dns: { resolves: boolean; error?: string };
}

const DAY_MS = 86_400_000;

export async function collectOpsHealth(opts: { domain: string; proxyHost?: string; deps?: OpsDeps }): Promise<OpsHealth> {
  const { domain, proxyHost = "caddy", deps = {} } = opts;
  const nowMs = deps.nowMs ?? (() => Date.now());
  const probeTls = deps.tlsProbe ?? tlsProbe;
  const resolve4 = deps.resolve4 ?? dnsResolve4;

  const reachability = await checkReachability({ domain, proxyHost, nowMs, probe: deps.probe });

  let tls: OpsHealth["tls"];
  try {
    const notAfter = await probeTls(domain, proxyHost);
    tls = { daysToExpiry: Math.floor((notAfter.getTime() - nowMs()) / DAY_MS) };
  } catch (err) {
    tls = { daysToExpiry: null, error: err instanceof Error ? err.message : String(err) };
  }

  let dns: OpsHealth["dns"];
  try {
    const addrs = await resolve4(domain);
    dns = { resolves: addrs.length > 0 };
  } catch (err) {
    dns = { resolves: false, error: err instanceof Error ? err.message : String(err) };
  }

  return { reachability, tls, dns };
}
