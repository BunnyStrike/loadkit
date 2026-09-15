# rigbench communication + results architecture (design note)

**Date:** 2026-07-22. Operator question: how should devices communicate and where do results go —
via couchrig.com as host, or LAN-direct with self-announced IPs? Answer: **both, layered** — they
solve different problems.

## Three concerns, not one
1. **Orchestration** (Mac controller drives a device: push binary, run a plan, screenshot).
2. **Results storage** (sealed bundles → a durable DB).
3. **Publishing** (numbers appear on couchrig.com / gamesrevealed.com pages).

| concern | transport | rationale |
|---|---|---|
| Orchestration | **LAN direct** | Low latency, works offline, PROVEN 2026-07-22 (SSH + `input serve` + screenshots). Cloud round-trips to start a local benchmark add latency + a dependency for nothing. |
| Results storage | **couchrig.com host DB** | This is the P2 "site ingestion" already in the spec. Where "results go into the DB." |
| Publishing | **couchrig.com host** | The sites read from that DB — the whole point. |

## The layered plan
- **Now / near-term — LAN direct + self-announcing discovery.** Keep the current SSH/rig model,
  but add device self-announcement (mDNS/zeroconf, or a tiny announce beacon) so the controller
  finds a device without hand-managing IPs. Directly motivated by tonight: the box's IP churned
  (WiFi .55 → Ethernet .59) and required manual re-registration. `rig link`/`devices` already
  exist; discovery removes the manual IP step.
- **P2 — couchrig.com as results DB + publish surface.** Upload sealed bundles; couchrig stores
  and the sites render. This is the existing P2 phase.
- **Later — optional host-mediated check-in channel.** For the cases LAN can't reach: a device at
  a different location, async unattended fleet coordination (device checks in, gets work, posts
  results), and public submissions (v2). Host-mediated is the RIGHT answer for cross-network and
  async — it does not replace LAN for same-room real-time control.

## Why NOT route orchestration through the host
Adds a cloud dependency + latency to something that works locally; a run couldn't proceed if the
site or internet is down (and the box already has network-stability issues); more attack surface.
The cloud's job is durable storage + publishing + public submissions — not real-time device control.

## HARD DEPENDENCY: signing — SATISFIED for the operator-trusted path (2026-09-14)
The moment results flow into a **shared** couchrig DB — and absolutely for public submissions —
`bundle_hash` (a content hash) is insufficient: anyone can edit a manifest and recompute a matching
hash. Needs **HMAC or signing** first, which changes the `Verify` interface.

**Done via Ed25519** (chosen over HMAC so the tool can be open-sourced and third parties can verify
with only a public key). Two layers shipped:
- **At-rest bundle signing** — `rigbench sign`/`keygen`, signature in the `seal.json` sidecar, verified
  against a configured `RIGBENCH_TRUSTED_PUBKEY` (spec `docs/superpowers/specs/2026-09-14-rigbench-ed25519-signing-design.md`).
- **Upload signing** — `rigbench push` signs the exact upload payload with the runner's key
  (`X-Rigbench-Signature` header); couchrig's ingest verifies it against `Runners.signingPublicKey`
  and rejects a key-registered runner's unsigned/invalid uploads (spec
  `docs/superpowers/specs/2026-09-14-couchrig-verify-ingest-signature-design.md`). Go-sign ↔ Node-verify
  interop proven.

Enforcement is per-runner and opt-in: a runner with no registered key is grandfathered until the
operator registers one. **Still open:** community/public submissions (multi-key trust tiers, rotation,
revocation) and recomputing the aggregate from signed frametimes.

## Operator's "communicate through it" idea
Beyond results upload, a host-mediated **control/status channel** (trigger a run, see fleet status
from anywhere via couchrig — like the nova-pm mobile fleet control) is a reasonable operator
convenience for P2/P3. Same signing dependency applies to any command channel.
