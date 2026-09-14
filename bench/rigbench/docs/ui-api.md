# `rigbench ui` — HTTP API reference

`internal/uiserver` is an HTTP adapter over rigbench's existing packages (`gamerecipe`, `route`,
`plan`, `store`, `profile`) — it holds no benchmark logic of its own. `rigbench ui` starts it. This
document is Phase 2 of `docs/superpowers/specs/2026-08-02-rigbench-operator-console-design.md`:
**the API only, no frontend.** Every example below was captured by actually running the built
binary and curling it — see "How this document was produced" at the bottom for exactly how, so it
can be reproduced.

## Starting it

```
rigbench ui [--port 7777] [--recipes recipes/games] [--routes routes] [--plans plans]
            [--store index.sqlite] [--devices ~/.rigbench/devices.json]
            [--device-host <ssh alias>] [--remote-bin ...] [--remote-work ...]
```

```
$ rigbench ui --port 7799 --recipes recipes/games --routes routes --plans plans --store index.sqlite
rigbench ui: http://127.0.0.1:7799
```

## Loopback only, no auth — and why

`ListenAndServe` binds `127.0.0.1:<port>` unconditionally; **the bind address is not a flag** (see
`internal/uiserver/server.go`'s `listenAddr`). There is no authentication layer anywhere in this
package. Two things follow from that combination, and both are load-bearing for how this API must
be treated by any client, including a future frontend:

- **This server starts real processes on real hardware** (a benchmark run, over SSH, on a device
  named by `--device-host`). Binding anywhere but loopback would expose "start a process on my
  benchmark rig" to the LAN with no login. It stays loopback-only so the only thing that can reach
  it is something already running on the same machine as the operator.
- **"Loopback only" does not mean "only reachable by the operator."** Any page open in the
  operator's browser can also issue requests to `127.0.0.1:7777` — this is the standard
  CSRF/DNS-rebinding threat model for unauthenticated localhost services, and the codebase treats it
  as real: several handlers (`/api/score`'s `?plan=`, `handleRunEvents`) have comments and tests
  specifically about not letting an attacker-controlled request field or path segment leak an
  absolute filesystem path or raw remote command output back through this API. There is no login
  because loopback-only was judged sufficient against "a stranger on the network," not against "a
  malicious tab" — and it was **not** sufficient; see the next section for what closed that.

## The local-caller gate: `Host`, `Origin`, `Content-Type`

The final review of this branch demonstrated the "malicious tab" case for real. A page on any site
the operator has open could start a benchmark run on real hardware with a plain HTML form — no
JavaScript, no CORS permission, no preflight:

```html
<form method="POST" action="http://127.0.0.1:7777/api/runs" enctype="text/plain">
  <input name='{"device":"steammachine","game":"7zip","ladder":"plans/x.yaml"}' value="">
```

`text/plain` is a CORS-safelisted request `Content-Type`, so the browser sends it without asking;
the trailing `=\r\n` a `text/plain` form appends is ignored by Go's `json.Decoder`, which stops at
the end of the object. That returned `202` and launched a run. `POST /api/doctor` needed no body
at all.

`internal/uiserver/server.go`'s `localCallerOnly` now wraps the **whole** mux (not each route, so a
route added later cannot forget it) and enforces three things:

1. **`Host` must be loopback** — `127.0.0.1`, `[::1]` or `localhost`, with or without a port.
   Anything else is `403`. This also closes DNS rebinding for the GET endpoints, which otherwise
   disclose the device registry, the run index and every score to a page whose own hostname happens
   to resolve to `127.0.0.1`.
2. **`Origin`, if present, must be a loopback origin.** An *absent* `Origin` is accepted on purpose:
   `curl`, an editor's REST client, and a local GUI's own same-origin GETs send none. A browser sends
   one on every cross-origin `POST` and on every `fetch()`/XHR it treats as CORS, so "present and not
   loopback" means "a page somewhere else is calling this API".

   **It does not send one on every cross-origin request**, and that gap is exactly the documented
   GET work-amplification residual below: a *no-cors subresource* load — `<img src>`, `<script src>`,
   a stylesheet — is a cross-origin `GET` that carries **no `Origin` header at all**, so it lands in
   the same "absent, therefore accepted" branch as `curl`. The page still cannot read the response
   (no `Access-Control-Allow-Origin` is ever sent, and check 1 still closes DNS rebinding) — but it
   can make this server do repeated real work against the device under test. See
   `SESSION-STATE.md`'s residual paragraph, which states the same thing.
3. **`POST` must be `Content-Type: application/json`.** `application/json` is *not* CORS-safelisted,
   so requiring it forces a preflight that a cross-origin page cannot satisfy (this server sends no
   `Access-Control-Allow-Origin` at all). That single requirement kills the form above by itself; it
   is kept alongside the other two as defence in depth.

Refusals are `403` with a path-free message:

```
$ curl -s -w '\nHTTP %{http_code}\n' -X POST http://127.0.0.1:7800/api/runs \
    -H 'Content-Type: text/plain;charset=UTF-8' -H 'Origin: https://evil.example' \
    -H 'Host: attacker.rebind.example:7777' \
    --data-binary $'{"device":"steammachine","game":"7zip","ladder":"plans/x.yaml"}=\r\n'
{"error":"refused: this API answers only requests addressed to 127.0.0.1, [::1] or localhost; the Host header names something else"}
HTTP 403

$ curl -s -w '\nHTTP %{http_code}\n' -H 'Host: attacker.rebind.example:7777' http://127.0.0.1:7799/api/devices
{"error":"refused: this API answers only requests addressed to 127.0.0.1, [::1] or localhost; the Host header names something else"}
HTTP 403

$ curl -s -w '\nHTTP %{http_code}\n' -X POST http://127.0.0.1:7800/api/runs \
    -H 'Content-Type: application/json' -H 'Origin: https://evil.example' -d '{}'
{"error":"refused: cross-origin request; this API has no authentication and may only be called from a loopback origin or from a local tool that sends no Origin header"}
HTTP 403

$ curl -s -w '\nHTTP %{http_code}\n' -X POST http://127.0.0.1:7800/api/doctor
{"error":"refused: POST to this API requires Content-Type: application/json"}
HTTP 403
```

**What this means for clients:** every `POST` in this document must send
`-H 'Content-Type: application/json'`, including `POST /api/doctor`, which takes no body. `GET`s
need nothing extra. This is still not authentication — it is a same-origin gate, which is what
stops a *browser* being used as a confused deputy. Anything already running as the operator on the
same machine can still call this API; that has not changed and is not what the gate is for.

## What errors do and do not say

Every `4xx`/`5xx` message in this API is **composed by `internal/uiserver`**, never built from an
underlying package's error text. That is not cosmetic: `"…: "+err.Error()` leaks absolute
filesystem paths, and every path this server touches is either absolute already (the device
registry resolves through `os.UserHomeDir`, so it embeds the operator's *username*) or is
re-embedded into the error by whichever package produced it (`gamerecipe.Load`, `route.Load`,
`plan.Load`, `store.Open` all name the offending file). Those strings would be readable by any page
in the operator's browser. The full detail — path included — goes to the **server log**, which is
where an operator should look; the response says what failed and nothing about where. See
`logAndRefuse` in `server.go`.

## Endpoints

All responses are `application/json` (SSE aside). Errors are always `{"error": "<message>"}`.

### `GET /api/devices`

Reads the operator's device registry (`--devices`, default `~/.rigbench/devices.json`) — a file
deliberately kept outside the repo, since which machines an operator owns is local setup, not
project state. A missing file is `200 []`, not an error.

```
$ curl -s http://127.0.0.1:7799/api/devices
```
```json
[
  {
    "alias": "steammachine",
    "host": "192.168.x.x",
    "user": "deck",
    "device_id": "dd2893b5b4d4b3b8",
    "platform_id": "b4b7fd2c7514086d",
    "cpu": "AMD Custom CPU 1772",
    "board": "Valve Fremont",
    "os": "steamos",
    "session": "gamescope"
  }
]
```

### `GET /api/games`

Reads `--recipes` and returns the subset of each recipe the UI needs to list and gate a game — not
the whole recipe, so this package never becomes a second place recipe semantics are interpreted.

```
$ curl -s http://127.0.0.1:7799/api/games
```
```json
[
  {"id": "alien-isolation", "appid": "214490", "kind": "standalone_benchmark", "requires_session": "any", "passes": 3},
  {"id": "cyberpunk2077", "appid": "1091500", "kind": "game_benchmark", "requires_session": "any", "passes": 3},
  {"id": "metro-exodus", "appid": "1449560", "kind": "standalone_benchmark", "requires_session": "desktop", "passes": 3},
  {"id": "portal2", "appid": "620", "kind": "standalone_benchmark", "requires_session": "any", "passes": 3},
  {"id": "spider-man-remastered", "appid": "1817070", "kind": "fixed_route", "requires_session": "any", "passes": 3},
  {"id": "starfield", "appid": "1716740", "kind": "fixed_route", "requires_session": "any", "passes": 3}
]
```

### `GET /api/plans`

Reads `--plans` for every `*.yaml` file that parses as a plan. A file that fails to parse is
skipped, not fatal — one bad plan must not hide every other plan from the UI.

```
$ curl -s http://127.0.0.1:7799/api/plans
```
```json
[
  {"name": "tier0", "file": "tier0.yaml", "workloads": ["blender-monster", "y-cruncher", "7zip"]}
]
```

### `GET /api/routes`

Reads `--routes` for every `*.route.yaml` file.

```
$ curl -s http://127.0.0.1:7799/api/routes
```
```json
[
  {"name": "cyberpunk-benchmark", "steps": 33},
  {"name": "cyberpunk-quit", "steps": 2},
  {"name": "spider-man-fixed", "steps": 6},
  {"name": "starfield-fixed", "steps": 10}
]
```

### `GET /api/runs`

Reads the sqlite index (`--store`) and returns every indexed run, sorted by run id. **Every numeric
field travels with `bundle_hash` and `capture_source`** — this is not decoration; it is the
project's core rule ("no number without a bundle hash") expressed in the response shape, so a UI
built on it cannot render an unevidenced figure even by accident.

```
$ curl -s http://127.0.0.1:7799/api/runs
```
```json
[
  {
    "run_id": "import-demo-device-demo-platform-7zip-p1-50e0ac1537c7",
    "device_id": "demo-device",
    "platform_id": "demo-platform",
    "workload": "7zip",
    "pass": 1,
    "bundle_hash": "cce161838bf7745b5277ba585ad5162521248082e9e809f8aede76acd0c3607e",
    "capture_source": "imported",
    "fps_avg": 74.48213116126722,
    "fps_1pct_low": 15.416153877465826
  }
]
```

### `GET /api/runs/{id}`

Returns the whole manifest + metrics for one run (the list endpoint above deliberately trims the
fields; the detail view is where a provenance panel would read `settings`, `primed`, `files`
hashes, `regime_modes`, etc.). `404` with `{"error": "no indexed run with id <id>"}` if unknown.

```
$ curl -s http://127.0.0.1:7799/api/runs/import-demo-device-demo-platform-7zip-p1-50e0ac1537c7
```
```json
{
  "manifest": {
    "run_id": "import-demo-device-demo-platform-7zip-p1-50e0ac1537c7",
    "device_id": "demo-device",
    "platform_id": "demo-platform",
    "workload": "7zip",
    "pass": 1,
    "settings": {"preset": "high", "resolution": "1440p"},
    "settings_hash": "",
    "primed": false,
    "cache_warmed": false,
    "shader_cache_state": "cold",
    "capture_tool": "mangohud",
    "capture_source": "imported",
    "started_at": "2026-08-03T23:35:20Z",
    "files": {
      "frames.csv": "50e0ac1537c7735b1761411b5e3372da3aac45b8984d7dc674de809e197e4db9",
      "metrics.json": "550d002484bbffa2c21150ceb8b85dc1d4a67328c1ea2ee2dee46057201740a1"
    },
    "bundle_hash": "cce161838bf7745b5277ba585ad5162521248082e9e809f8aede76acd0c3607e"
  },
  "metrics": {
    "frame_count": 8934,
    "corrupt_frames": 1,
    "duration_ms": 119961.658732,
    "fps_avg": 74.48213116126722,
    "fps_1pct_low": 15.416153877465826,
    "fps_0p1pct_low": 3.4521267689992117,
    "stutter_pct": 1.2312513991493172,
    "multi_regime": true,
    "regime_count": 2,
    "aggregate": false
  }
}
```

(Some fields elided with `...` above for brevity; the real response is the complete `bundle.Manifest`
+ `metrics.Metrics` structs, unfiltered.)

### `GET /api/score`

Builds a `profile.Profile` (rig index) for a device+platform against a baseline.

**Refuses without `baseline` and `baseline_platform`** — `400`, mirroring the CLI's own refusal
verbatim:

```
$ curl -s -w '\nHTTP %{http_code}\n' 'http://127.0.0.1:7799/api/score?device=demo-device&platform=demo-platform'
{"error":"baseline and baseline_platform are required; a score without a named baseline is meaningless"}
HTTP 400
```

**The workload set comes from a plan file, not from whatever happens to be indexed.** An earlier
revision of this handler derived the workload list by scanning the store for every workload already
indexed for the requested device+platform — that is unsound: two identical requests made minutes
apart could silently score different workload sets, and therefore land on different `rig_index`
values, purely because another run finished indexing in between, with nothing in the response to
say so. Instead `/api/score` reads its workload set (and `max_spread_pct`) from a plan file exactly
the way `rigbench score` does: `?plan=` names a file under `--plans` (a bare file name only — `/`,
`\`, or `..` in it is a `400`, since `?plan=` is attacker-reachable per the loopback threat model
above and the resolved workload list is echoed back in the response), defaulting to `tier0.yaml`
when omitted. `?workload=` (repeatable) overrides the plan's list for an ad hoc question.
`?max_spread_pct=` overrides the plan's noise threshold; an unparseable value is a `400`, not a
silent fallback to the plan's default — the threshold decides whether a pass counts as "measured" or
"too spread to trust," so a wrong number silently standing in for a rejected request is exactly the
"fail toward a number" outcome this project forbids. The resolved workload list is always echoed
back as `workloads` in the response, so nothing about what was scored is left implicit.

**The response is an envelope: `{"profile": {...}, "workloads": [...]}`.** The profile document is
nested rather than flattened, and this is load-bearing rather than stylistic —
`internal/schema/v1/profile.schema.json` is `additionalProperties: false` throughout (it is a closed
contract consumed by couchrig, Games Revealed and loadkit), so a profile object carrying an extra
`workloads` key could never satisfy it. An earlier revision of this endpoint emitted exactly that.

**The profile is validated against that schema before it is served** — `handleScore` calls
`schema.ValidateProfile` on the exact bytes it is about to write, mirroring `rigbench score`, whose
own comment reads "a profile that does not satisfy the published contract must never leave the
tool, even to a terminal." An HTTP response is a wider door than a terminal, so the same rule
applies with more force. A profile that fails validation is a `500` with no numbers in it, never a
`200` with a `rig_index`.

```
$ curl -s 'http://127.0.0.1:7799/api/score?device=demo-device&platform=demo-platform&baseline=demo-device&baseline_platform=demo-platform&plan=tier0.yaml&workload=blender-monster'
```
```json
{
  "profile": {
    "device_id": "demo-device",
    "platform_id": "demo-platform",
    "baseline_device_id": "demo-device",
    "baseline_platform_id": "demo-platform",
    "aggregates": {
      "blender-monster": {
        "workload": "blender-monster",
        "n_passes": 1,
        "fps_avg": 55.23298936178747,
        "fps_1pct_low": 18.647122974950697,
        "pacing_ms": 0.8147812233126991,
        "spread_pct": 0,
        "bundle_hashes": ["e1b4378a002a33812c4bddd2753339cf4f6b15e09e6d6708283ddc963197aed7"],
        "valid": false,
        "invalid_reason": "pass with primed=false (e1b4378a002a33812c4bddd2753339cf4f6b15e09e6d6708283ddc963197aed7)",
        "raster_unusable": true,
        "frame_cap_hz": 60
      }
    },
    "axes": {"raster": 0, "pacing": 0, "efficiency": 0},
    "rig_index": 0,
    "score_model": "rigindex@v0",
    "power_source": ""
  },
  "workloads": ["blender-monster"]
}
```

Note `"valid": false` above: the demo run used to produce this example was `import`ed by hand
(`primed=false`), so the aggregate correctly refuses to count as a measured score rather than
quietly averaging in an unproven pass — the same honesty rule playing out in a live response.
`"raster_unusable": true` with `"frame_cap_hz": 60` is the same idea one level down: that capture is
frame-capped, so its `fps_avg` measures the cap and is excluded from the raster axis.

**`multi_regime` is schema-legal — it is a flag, not a gate.** `score.Aggregate` has a `multi_regime`
field, and `profile.schema.json` lists it (see the schema's `aggregates` → `properties` block), so a
profile built from a multi-regime capture — like the `7zip` demo import shown under `GET
/api/runs/{id}` above, whose `metrics.multi_regime` is `true` — validates cleanly through
`handleScore`'s `schema.ValidateProfile` call and is served as an ordinary `200` with a `rig_index`,
not refused. (This section previously said the opposite: that the field was unlisted and every
multi-regime profile failed validation with `HTTP 500`. It was fixed by adding `multi_regime` to
`profile.schema.json`.)

The field means at least one contributing pass detected a frametime distribution that splits into
2+ well-separated, non-trivial modes (`internal/metrics/regime.go`) — the signature of a route that
mixes distinct workloads (menu + gameplay + a cutscene, say) rather than measuring one thing.
`score.Aggregate_` sets it whenever any pass reports it, but — unlike `raster_unusable`, which
excludes a capped `fps_avg` from the raster axis — it deliberately gates nothing: `ComputeAxes` never
reads `MultiRegime`, so a multi-regime workload that is otherwise valid (enough passes, no
primed/cache-warmed gate failure, spread within band) is served with `"valid": true` and its
`fps_avg` folded into `rig_index` exactly as if the capture were single-regime. The flag exists so an
operator can see that happened — the decision to trust or re-capture the route is left to them, not
made by this endpoint or the schema.

Other `400`s:

```
$ curl -s -w '\nHTTP %{http_code}\n' 'http://127.0.0.1:7799/api/score?device=x&platform=y&baseline=x&baseline_platform=y&plan=../../etc/passwd'
{"error":"invalid plan name: must be a file name inside the plan directory, not a path"}
HTTP 400

$ curl -s -w '\nHTTP %{http_code}\n' 'http://127.0.0.1:7799/api/score?device=x&platform=y&baseline=x&baseline_platform=y&max_spread_pct=notanumber'
{"error":"max_spread_pct \"notanumber\" is not a number: strconv.ParseFloat: parsing \"notanumber\": invalid syntax"}
HTTP 400
```

### `POST /api/runs`

> ## ⚠️ Partial parity with `rigbench gamerun` — read before building a client
>
> `LaunchRequest` now carries `build_id`, `settings` and `cache_warmed` (previously the only way
> these existed was as a "scoped follow-up" TODO). All three are OPTIONAL, exactly like the CLI
> flags they map to — supplying none of them is a legitimate, if incomplete, run, not a request
> error. `ladder` is likewise optional now: `cmd/rigbench/gamerun_cmd.go` only requires `--ladder`
> for a recipe that is not `fixed_route`, and this API does not hold a copy of that per-recipe
> distinction (see `internal/uiserver/server.go`'s "no benchmark logic" package doc) — the remote
> `rigbench gamerun` still enforces "ladder required for THIS recipe" itself, and reports a missing
> one through the run's own status file (`terminal: true, ok: false`), the same way any other
> refusal in that CLI does.
>
> | Was missing | Now |
> |---|---|
> | `--cache-warmed` was never passed | `LaunchRequest.cache_warmed` (bool). Its default is still `false` — **on purpose**: a cold-cache run under-reports, and `internal/score/aggregate.go` correctly marks any aggregate containing a `cache_warmed=false` pass invalid. This field is never inferred or defaulted true; the operator must explicitly affirm the claim. |
> | `--build-id` was never passed | `LaunchRequest.build_id` (string, digits only — the Steam appmanifest `buildid`). Required for couchrig approval on a format that does not self-report its own build (alien-isolation, source-timedemo, mangohud), but optional at this API layer, same as the flag. |
> | `--settings` was never passed | `LaunchRequest.settings` (string, `key=value,key=value`). The loosest field this API accepts — see `settingsPattern` in `internal/uiserver/launch.go` for the exact charset and why. |
> | `ladder` was required but ignored on the `fixed_route` path | `ladder` is optional now; omit it for a `fixed_route` recipe. |
>
> **Still a known, out-of-scope gap:** `--exe` defaults to `Cyberpunk2077.exe` with no per-recipe
> override in this request shape, and a `fixed_route` capture's manifest does not currently record
> `cache_warmed` at all regardless of what `rigbench gamerun --cache-warmed` was passed on the
> command line (`cmd/rigbench/fixedroute_cmd.go`'s `doImport` call never sets it) — that is a
> pre-existing gap in the CLI's own fixed_route path, not something this endpoint introduces or can
> paper over from here.

Starts a run and returns immediately. Body (`ladder`, `build_id`, `settings` and `cache_warmed` are
all optional):

```json
{
  "device": "steammachine",
  "game": "alien-isolation",
  "ladder": "plans/alien-1440p.yaml",
  "build_id": "5273932455",
  "settings": "preset=high,resolution=1440p",
  "cache_warmed": true
}
```

**Returns `202 Accepted`, not `200`, because the run is detached and outlives the request.** The
device-side process is started via `systemd-run --user` specifically so it survives the SSH
connection this request rides in on closing (see "The SSH driver" below) — by the time the HTTP
response is written, the launch attempt has succeeded or failed, but the *run itself* is still going
and has its own lifecycle (poll `GET /api/runs/{id}/events`, or wait for it to land in
`GET /api/runs`). `202` communicates that: the request was accepted and acted on, but body ≠ result.

The `202` body is the run id and a URL **into this API** — never a location on the device:

```json
{
  "run_id": "alien-isolation-1785785553",
  "events_path": "/api/runs/alien-isolation-1785785553/events"
}
```

It previously also carried `status_file`, the *absolute path of the run's status file on the
device* (e.g. `/home/deck/rigbench-work/status-alien-isolation-1785785553.json`), disclosing the
device's remote user and working directory on every successful launch to anything that could reach
this API. Nothing consumed it — the SSE endpoint recomputes that path from the run id inside the SSH
driver — so it is gone. Follow a run through `events_path`; there is no supported way to address the
device's filesystem through this API, by design.

Every field is validated (missing fields, shell metacharacters, leading `-` as an argument-injection
guard, `..` path traversal) **before** anything touches hardware:

```
$ curl -s -w '\nHTTP %{http_code}\n' -X POST http://127.0.0.1:7800/api/runs \
    -H 'Content-Type: application/json' -d 'not json'
{"error":"request body is not valid JSON: invalid character 'o' in literal null (expecting 'u')"}
HTTP 400

$ curl -s -w '\nHTTP %{http_code}\n' -X POST http://127.0.0.1:7800/api/runs \
    -H 'Content-Type: application/json' -d '{}'
{"error":"missing required field(s): device, game"}
HTTP 400

$ curl -s -w '\nHTTP %{http_code}\n' -X POST http://127.0.0.1:7800/api/runs \
    -H 'Content-Type: application/json' \
    -d '{"device":"x;rm -rf","game":"7zip","ladder":"plans/x.yaml"}'
{"error":"device must start with a letter or digit and contain only letters, digits, dot, dash, or underscore"}
HTTP 400
```

A request naming a device other than the one this server was started against is refused (`409`)
without ever reaching the network — the check is `req.Device != s.Host` before any `ssh` invocation:

```
$ curl -s -w '\nHTTP %{http_code}\n' -X POST http://127.0.0.1:7800/api/runs \
    -H 'Content-Type: application/json' -d '{"device":"steammachine","game":"7zip","ladder":"plans/x.yaml"}'
{"error":"this console is configured for device \"demo-only-no-network\"; refusing to launch a request naming device \"steammachine\""}
HTTP 409
```

**Without `--device-host`, this server is read-only** (see "Read-only mode" below):

```
$ curl -s -w '\nHTTP %{http_code}\n' -X POST http://127.0.0.1:7799/api/runs \
    -H 'Content-Type: application/json' -d '{}'
{"error":"this server has no launcher configured; it can browse results but not start runs"}
HTTP 503
```

### `POST /api/doctor`

Runs `rigbench doctor --json` on the configured device and passes the report through **verbatim** —
doctor already decides what passes and fails; re-interpreting it here would be exactly the kind of
logic leak this package exists to avoid.

```
$ curl -s -w '\nHTTP %{http_code}\n' -X POST http://127.0.0.1:7799/api/doctor \
    -H 'Content-Type: application/json'
{"error":"this server has no device configured; it cannot run doctor"}
HTTP 503
```

(The `Content-Type` header is required even though this endpoint takes no body — see "The
local-caller gate" above. `POST /api/doctor` needing no body at all is precisely why the gate
cannot rely on body shape.)

### `GET /api/runs/{id}/events` — SSE

Streams a run's live status as Server-Sent Events. **Each frame carries the whole cumulative
snapshot, never a delta** — the underlying `--status-file` contract (`internal/gamerun/status.go`)
defines `events[]` as append-only from the start of the run, so a client that reconnects or misses a
poll loses nothing: the next frame it does see has everything. The stream sends one frame
immediately, then polls every 2s, and closes the connection once the snapshot's `terminal` field is
true.

```
$ curl -s -N http://127.0.0.1:7801/api/runs/alien-isolation-1785785553/events
```
```
data: {"run_id":"alien-isolation-1785785553","phase":"done","terminal":true,"ok":true,"events":[{"at":"2026-08-03T19:32:33Z","kind":"pass_started","detail":"pass 1"},{"at":"2026-08-03T19:34:57Z","kind":"bundle_sealed","detail":"7ee2006bafd..."},{"at":"2026-08-03T19:34:57Z","kind":"pass_imported","detail":"run-abc123"}]}

```

**A client MUST call `.close()` on the EventSource when it sees a terminal frame.** The stream ends
cleanly at `terminal: true` — and per the EventSource spec, a browser *reconnects* (after ~3s) on a
clean close. Each reconnect costs another `ssh` + `cat` **on the device under test**, forever, for a
run that finished. Nothing on the server side can distinguish that reconnect from a legitimate new
subscriber, so closing is the client's job:

```js
es.onmessage = (e) => { const s = JSON.parse(e.data); if (s.terminal) es.close(); };
```

**Three different run-id namespaces are in play; do not assume they match.**

- the **controller-stamped** id returned by `POST /api/runs` — built by the SSH driver as
  `<game>-<unix seconds>` at the moment the launch command is composed;
- the **device-stamped** id inside the status file, which the remote `gamerun` writes for itself;
- the **bundle run id** in `GET /api/runs` (e.g.
  `import-demo-device-demo-platform-7zip-p1-50e0ac1537c7`), which is derived from the sealed bundle
  and is a different scheme entirely.

The first two are computed independently from a clock, so if the two epochs straddle a second
boundary, **an SSE frame's `run_id` can differ by one from the id the launch returned.** Correlate a
live stream by the URL you opened (which is authoritative — it is what the status file is named
after), not by matching `run_id` between the launch response and the frames. To find the run
afterwards in `GET /api/runs`, match on `device_id` + `workload` + `pass` + the bundle hash, not on
either live id.

**A client must poll and must never `tail` the status file.** The file is written temp+rename, so
`rename` *replaces the inode* — `tail -f` (or any inode-following watch) keeps reading the old,
now-deleted file and silently sees nothing forever, forever looking like a stalled run that is
actually progressing normally. Every implementation of the `StatusSource` interface (the real one is
`internal/uiserver/ssh.go`, which uses `cat`, deliberately not `tail -f`, over SSH) must re-open and
re-read the whole file on every poll. Because the contract is cumulative, a poll that misses a beat
still recovers full history on the next one.

Without a status source configured (no `--device-host`):

```
$ curl -s -w '\nHTTP %{http_code}\n' http://127.0.0.1:7799/api/runs/anything/events
{"error":"this server has no status source configured; it cannot follow live runs"}
HTTP 503
```

## Read-only mode: no `--device-host` means no hardware access

`Config.Launcher` and `Config.Status` are both `nil` unless `rigbench ui` is started with
`--device-host <ssh alias>`. This is a deliberate, supported mode — "browse a corpus on a machine
with no devices attached" — not a half-configured error state. Concretely, without `--device-host`:

- `POST /api/runs` → `503`
- `POST /api/doctor` → `503`
- `GET /api/runs/{id}/events` → `503`

`GET /api/devices`, `/api/games`, `/api/plans`, `/api/routes`, `/api/runs`, `/api/runs/{id}`, and
`/api/score` all work normally in this mode, since none of them touch a device.

## The SSH driver (`internal/uiserver/ssh.go`)

This is the **only** code in Phase 2 that touches real hardware — every HTTP handler above is
testable with `httptest` and a fake `Launcher`/`StatusSource`, with no device present. When
`--device-host` is set, `NewSSH` builds one driver that implements both interfaces and:

- launches via `systemd-run --user`, detached, so the run survives the SSH connection closing
  (bare `nohup`/`setsid` were tried against the real hardware and were not enough — see
  `FINDINGS.md`);
- passes **absolute** `--recipes`/`--routes`/`--bundles`/`--store` to the remote `rigbench gamerun`,
  so the remote working directory can never silently decide which recipe or route runs;
- multiplexes all traffic to a device over one SSH `ControlMaster` connection (`ControlPersist=10m`),
  established once, so `Read` polls are a channel on an existing connection rather than a fresh
  handshake each time — the observer sits on the controller, not the device under test, but the
  perturbation gate still holds this path to the same bar;
- reads status with `cat`, never `tail -f`, for the temp+rename reason above;
- takes the HTTP request's `context.Context` into `Read` and runs `ssh` via `exec.CommandContext`,
  so a client that closes its event stream kills the in-flight `ssh` instead of leaving it (and the
  `cat` it spawned on the measured device) to finish unobserved; `Launch`/`Doctor`, which have no
  client context to inherit, use a bounded one (`sshCommandTimeout`) rather than blocking forever
  against an unreachable device;
- **does not pass `--collect` to `systemd-run`** — a known rough edge, not fixed in this phase: a
  transient unit whose `gamerun` exits non-zero stays in `failed` state on the device instead of
  being garbage-collected, so it keeps showing up in the
  `systemctl --user list-units | grep -i bench` check this project's own device notes recommend, and
  a stale failure can be mistaken for the current run. Clear them with
  `systemctl --user reset-failed` until this is addressed;
- shell-quotes every interpolated value and never returns raw remote stdout/stderr or an absolute
  filesystem path to an HTTP caller (see the `CONTRACT FOR IMPLEMENTERS` blocks in `launch.go` and
  `events.go` — this server is unauthenticated loopback, so anything in an error string is exposed
  to any page open in the operator's browser, not just the operator).

## What's proven and what isn't

Every handler above is covered by `httptest`-based unit tests (`internal/uiserver/*_test.go`), and
this document's request/response pairs were captured from the real running binary (see below) —
except the SSH driver's actual command-building, which is pinned by a pure unit test
(`buildLaunch`) rather than a live SSH round trip, and the SSE example and the `202` launch body,
which used a fake `StatusSource`/`Launcher` in-process rather than a real device (see below). **No endpoint in this API has been
exercised against the real Steam Machine.** `POST /api/runs` has never launched a real run over SSH;
`POST /api/doctor` and `GET /api/runs/{id}/events` have never talked to a real device's `doctor` or
status file. See `SESSION-STATE.md`'s dated entry for this phase for the full statement of that gap.

## Console UI

Phase 3 (`docs/superpowers/specs/2026-08-02-rigbench-operator-console-design.md`) added a React 19 +
Vite SPA at `internal/uiserver/web/` — five screens (Devices, New Run, Live Run, Results, Score) —
`go:embed`ed into the `rigbench` binary and served from `/` by the same process and origin as the
API documented above. This section covers the build, why same-origin serving is not a stylistic
choice, and how to iterate on the frontend without rebuilding Go on every change.

### Building it

```
make ui && make build
```

`make ui` runs `pnpm install && pnpm run build` inside `internal/uiserver/web`, which type-checks
(`tsc --noEmit`) and then runs `vite build` straight into `internal/uiserver/web/dist` — the exact
directory `//go:embed all:web/dist` in `internal/uiserver/embed.go` reads. `make build` then compiles
that into the `rigbench` binary. The two are separate `make` targets on purpose: `make ui` is **not**
a dependency of `build` or `test`, because a machine with no Node installed (this project's own
SteamOS devices under test, for one) must still be able to build and test rigbench — see "the
committed-placeholder arrangement" below for how that stays true.

### Served from `/`, same origin as the API — and why that is load-bearing, not incidental

`Server.Handler` in `internal/uiserver/server.go` mounts the embedded SPA at `GET /` on the *same*
`http.ServeMux`, behind the *same* `localCallerOnly` gate, as every `/api/...` route — there is no
separate static file server, no separate port, no separate origin. This is required, not just
convenient: `localCallerOnly`'s second check refuses any `POST` (and, via the `Host` check, any
request at all) whose `Origin` is present and not loopback. A SPA served from a different origin —
its own dev server on another port, a CDN, a `file://` page — would itself be the "page somewhere
else" that gate exists to stop; every API call the console makes would be cross-origin and get `403`d
by the exact mechanism documented above under "The local-caller gate". Same-origin serving isn't
solving a CORS inconvenience — it's how the console avoids *being* the threat the gate was built
against.

`staticHandler` (`internal/uiserver/embed.go`) falls back to `index.html` for any unrecognized
non-`/api/` path, which is what lets a client-side route like `/runs` survive a hard refresh or a
pasted deep link — see the smoke test below, which checks exactly that.

### `pnpm dev` for iteration

Rebuilding Go on every frontend change is too slow for UI work, so `internal/uiserver/web/vite.config.ts`
runs a real dev server with hot module reload:

```
cd internal/uiserver/web && pnpm dev
```

This serves the SPA on Vite's own port (default 5173) and proxies `/api/*` requests to
`http://127.0.0.1:7777` (`server.proxy` in `vite.config.ts`) — so a `rigbench ui` instance must be
running separately on port 7777 for API calls to resolve. The proxy exists for the same reason
same-origin serving does in production: without it, the browser would send `Origin: http://localhost:5173`
on every API call, and `localCallerOnly` would correctly `403` it as cross-origin. Vite's dev-server
proxy makes the *browser's* request same-origin (to `localhost:5173`) while forwarding it server-side
to the real API port, so the console works under HMR without loosening the gate.

### The committed-placeholder arrangement

`internal/uiserver/web/dist/index.html` is committed to the repo — deliberately, and it is not the
built SPA. `go:embed` fails at **compile time** if its target directory doesn't exist, so a fresh
clone with no Node installed would fail to `go build` at all without something in `web/dist/`. The
committed file is a small placeholder page ("rigbench console assets have not been built. Run `make
ui`.") that satisfies the embed directive and keeps `CGO_ENABLED=0 go test ./...` and `make build`
Node-free, as this project's tests require.

`make ui` (`vite build`) writes its real output to that exact same path, so running it leaves
`internal/uiserver/web/dist/index.html` modified in git — that's the build doing its job, not a
mistake. **Run `make ui-reset` (`git checkout -- internal/uiserver/web/dist/index.html`) before
committing** to restore the placeholder; committing the built file would replace the Node-free
fallback with something that happens to work today and silently stops being Node-free-buildable the
next time the SPA changes shape. `git status` should show that file clean before any commit that
touches this area.

### Smoke-tested, not hardware-verified

The build-and-serve path itself has been smoke-tested against the real built binary (not merely unit
tests): `make ui && make build`, start `./dist/rigbench ui --port 7801 ...`, then

```
$ curl -s -o /dev/null -w 'GET / -> %{http_code}\n' http://127.0.0.1:7801/
GET / -> 200
$ curl -s -o /dev/null -w 'GET /runs (deep link) -> %{http_code}\n' http://127.0.0.1:7801/runs
GET /runs (deep link) -> 200
$ curl -s -w 'GET /api/nope -> %{http_code}\n' http://127.0.0.1:7801/api/nope
{"error":"no such endpoint: /api/nope"}
GET /api/nope -> 404
```

`200`/`200`/`404`, matching what `staticHandler`'s `/api/` guard is supposed to produce: the SPA
answers `/` and any deep link (`/runs` survives a cold GET, not just a client-side navigation, which
is the actual proof that a browser refresh on that URL works), and an unknown `/api/` path still
returns a real JSON `404` rather than being swallowed by the SPA's catch-all. Had the third result not
been `404`, the SPA would be shadowing the API and that would be a bug in `staticHandler`'s ordering,
not a footnote. The server was killed and the port and process confirmed clear afterward. This
confirms the build and serving arrangement works end to end on this machine — it is **not** a
hardware verification of anything the console can *do* (launching or watching a real run); see
`SESSION-STATE.md`'s dated entry for this phase for that distinction.

## How this document was produced

`make build` produced `dist/rigbench`. Every catalog/runs/score/doctor/launch example above is
`curl` output from that binary running against the repo's real `recipes/`, `routes/`, and
`plans/tier0.yaml`, an index built by actually running `rigbench import --format mangohud` against
the real MangoHud captures already in this repo
(`testdata/mangohud-game/steamos-navi33-control-dx12-1.csv` for the `7zip` rows and
`…-gamemode-1.csv` for `blender-monster`), imported under a synthetic `demo-device`/`demo-platform`
id so no claim is made about them representing real hardware, and a copy of the operator's real
`~/.rigbench/devices.json` (host IP redacted above). The `POST /api/runs` 409/400 examples ran
against a second instance started with `--device-host demo-only-no-network`, a hostname that does
not exist — safe to use because `Launch`'s device-name check runs *before* the SSH call, so no
network I/O occurred.

The `403` examples in "The local-caller gate", the `/api/score` envelope and its schema-refusal
`500`, and the `Content-Type`-carrying `POST` examples were all re-captured from a freshly built
binary after this branch's final fix wave — they are not edited copies of the pre-fix output. The
`202` launch body and the SSE example were produced by throwaway in-process servers built from
`internal/uiserver.New` with a fake `Launcher`/`StatusSource` (the same technique `launch_test.go`
and `events_test.go` use), run for this purpose and deleted — not committed to the repo. No step in
producing this document touched the real Steam Machine.
