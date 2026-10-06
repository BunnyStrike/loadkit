package uiserver

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/bunnystrike/rigbench/internal/plan"
	"github.com/bunnystrike/rigbench/internal/profile"
	"github.com/bunnystrike/rigbench/internal/quarantine"
	"github.com/bunnystrike/rigbench/internal/schema"
	"github.com/bunnystrike/rigbench/internal/score"
	"github.com/bunnystrike/rigbench/internal/store"
)

// RunSummary is one indexed run as the UI sees it.
//
// BundleHash and CaptureSource are NOT optional decoration: the project's core
// rule is "no number without a bundle hash", so every numeric field on this
// struct travels with the evidence that backs it. A UI built on this shape
// cannot render an unevidenced figure even by accident.
type RunSummary struct {
	RunID          string  `json:"run_id"`
	DeviceID       string  `json:"device_id"`
	PlatformID     string  `json:"platform_id"`
	Workload       string  `json:"workload"`
	Pass           int     `json:"pass"`
	BundleHash     string  `json:"bundle_hash"`
	CaptureSource  string  `json:"capture_source"`
	FPSAvg         float64 `json:"fps_avg"`
	FPS1PercentLow float64 `json:"fps_1pct_low"`
	// FrameCapHz is a POINTER for the same reason metrics.Metrics uses one:
	// "not capped" must never be representable the same way as "capped at
	// 0 Hz". It rides on the list response because the honesty rules require
	// a frame cap to be prominent, and a badge only on a detail page is
	// buried by any reasonable reading of that word.
	FrameCapHz *float64 `json:"frame_cap_hz,omitempty"`
	// Aggregate is metrics.Metrics.Aggregate: the capture source only
	// reported a run-level average, so FPSAvg is real but FPS1PercentLow is
	// zero-FILLED, not measured. It is emitted even when false (no
	// omitempty) so a current server always states which of the two a
	// run's 1% low is; the console has to treat a missing field (an older
	// server) as unknown rather than as "measured", and it can only tell
	// those apart if a new server never omits it.
	Aggregate bool `json:"aggregate"`
}

// openStore opens the index per request rather than holding it open, so an
// operator can run `rigbench index` in another terminal and see the result
// without restarting the server.
func (s *Server) openStore() (*store.Store, error) { return store.Open(s.cfg.StorePath) }

// quarantineDir resolves the directory of bundle-exclusion entries for this
// server, applying the exact same default `rigbench score` computes inline
// in cmd/rigbench/main.go: quarantine.d beside the store file. Duplicating
// that one-line computation here (rather than, say, factoring it into
// internal/quarantine) keeps the two call sites - CLI flag default,
// `rigbench ui --quarantine` default - trivially inspectable side by side;
// see cmd/rigbench/ui.go for where s.cfg.QuarantineDir gets its non-default
// value from.
func (s *Server) quarantineDir() string {
	if s.cfg.QuarantineDir != "" {
		return s.cfg.QuarantineDir
	}
	return filepath.Join(filepath.Dir(s.cfg.StorePath), "quarantine.d")
}

func (s *Server) handleRuns(w http.ResponseWriter, r *http.Request) {
	st, err := s.openStore()
	if err != nil {
		// store.Open's error names the sqlite file ("store: migrate
		// /home/<operator>/rigbench/index.sqlite: unable to open database
		// file"); see logAndRefuse in server.go for why that may not be
		// forwarded to an unauthenticated caller.
		logAndRefuse(w, "opening the run index at "+s.cfg.StorePath, err,
			"cannot open the run index; see the server log for detail")
		return
	}
	defer st.Close()

	rows, err := st.All()
	if err != nil {
		logAndRefuse(w, "reading the run index at "+s.cfg.StorePath, err,
			"cannot read the run index; see the server log for detail")
		return
	}
	out := make([]RunSummary, 0, len(rows))
	for _, row := range rows {
		out = append(out, rowToSummary(row))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].RunID < out[j].RunID })
	writeJSON(w, http.StatusOK, out)
}

func rowToSummary(row store.Row) RunSummary {
	return RunSummary{
		RunID: row.Manifest.RunID, DeviceID: row.Manifest.DeviceID,
		PlatformID: row.Manifest.PlatformID, Workload: row.Manifest.Workload,
		Pass: row.Manifest.Pass, BundleHash: row.Manifest.BundleHash,
		CaptureSource: row.Manifest.CaptureSource,
		FPSAvg:        row.Metrics.FPSAvg, FPS1PercentLow: row.Metrics.FPS1PercentLow,
		FrameCapHz: row.Metrics.FrameCapHz, Aggregate: row.Metrics.Aggregate,
	}
}

func (s *Server) handleRunDetail(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	st, err := s.openStore()
	if err != nil {
		logAndRefuse(w, "opening the run index at "+s.cfg.StorePath, err,
			"cannot open the run index; see the server log for detail")
		return
	}
	defer st.Close()

	rows, err := st.All()
	if err != nil {
		logAndRefuse(w, "reading the run index at "+s.cfg.StorePath, err,
			"cannot read the run index; see the server log for detail")
		return
	}
	for _, row := range rows {
		if row.Manifest.RunID == id {
			// The detail view returns the whole manifest and metrics: the UI's
			// provenance panel needs every field, not the list subset.
			writeJSON(w, http.StatusOK, map[string]any{
				"manifest": row.Manifest, "metrics": row.Metrics,
			})
			return
		}
	}
	writeError(w, http.StatusNotFound, "no indexed run with id "+id)
}

// scoreResponse is an ENVELOPE around a profile.Profile, carrying the workload
// set that produced it alongside - not merged into - the profile document. The
// profile alone tells a client WHAT the numbers are; without the workload list
// a client cannot tell WHICH workloads were swept to get there, and two
// profiles that look comparable (same device, same baseline, same score_model)
// could silently be answers to different questions if the workload sets
// differed.
//
// It used to embed profile.Profile, so "workloads" appeared as one more key
// INSIDE the profile object. That was a contract violation, not a formatting
// choice: schema/v1/profile.schema.json sets additionalProperties:false
// throughout precisely because the profile document is a closed contract
// consumed by couchrig, Games Revealed and loadkit, so the flattened shape
// could never satisfy the published schema - this endpoint was emitting a
// document that `rigbench score` would have refused to print. Nesting the
// profile under "profile" keeps the document schema-clean and lets
// handleScore validate exactly the bytes a consumer will treat as a profile.
type scoreResponse struct {
	Profile   profile.Profile `json:"profile"`
	Workloads []string        `json:"workloads"`
}

func (s *Server) handleScore(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	baseline, basePlat := q.Get("baseline"), q.Get("baseline_platform")
	if baseline == "" || basePlat == "" {
		// Mirrors the CLI's refusal verbatim. 400, not 500: the request is
		// answerable, it is just not a meaningful question.
		writeError(w, http.StatusBadRequest,
			"baseline and baseline_platform are required; a score without a named baseline is meaningless")
		return
	}

	// The workload set - and the noise threshold that decides whether a pass
	// counts as "measured" or "too spread to trust" - is not something this
	// handler is free to infer from whatever happens to be sitting in the run
	// index at the moment a request lands. An earlier version of this handler
	// derived the workload list by scanning the store for every workload
	// already indexed for the requested device+platform. That is unsound: it
	// means two IDENTICAL requests, made minutes apart, can silently score
	// different sets of workloads - and therefore land on different
	// rig_index values - purely because another run finished indexing in
	// between, with nothing in the response to say so. A score is supposed to
	// be a comparable, reproducible number; a workload set that drifts with
	// the contents of the index makes that a lie.
	//
	// The CLI already solved this the right way: `rigbench score` always
	// reads its workload set (and MaxSpreadPct) from a plan file - a
	// deliberate, versioned, reviewed artifact - defaulting to
	// plans/tier0.yaml when the operator doesn't name one. This handler
	// mirrors that exactly, so the API and the CLI can never disagree about
	// what "the default score" means. `?plan=` lets a client point at a
	// different plan by name (still resolved under Config.PlanDir, never an
	// arbitrary path); `?workload=` (one or more) lets a client override the
	// plan's workload list outright for an ad hoc question, same as it did
	// before. Either way, the resolved list is echoed back in the response
	// (see scoreResponse) so nothing about what was scored is left implicit.
	planName := q.Get("plan")
	if planName == "" {
		planName = "tier0.yaml"
	}
	// planName is attacker-controlled: this server binds loopback with NO
	// authentication, so any page open in the operator's browser can issue
	// requests to it (the standard CSRF/DNS-rebinding threat model for
	// unauthenticated localhost services - "only reachable from
	// 127.0.0.1" does not mean "only reachable by the operator"). Unvalidated,
	// `?plan=../../../../etc/passwd` (or any absolute/relative path escaping
	// PlanDir) would let that page read an arbitrary file: the resolved
	// workload list is echoed straight back in the response body (see
	// scoreResponse), and the file need only contain a `workloads:` key to be
	// legible to the caller. So planName must be a bare file name confined to
	// PlanDir, never a path - reject any separator or ".." segment before it
	// ever reaches filepath.Join.
	if strings.ContainsAny(planName, `/\`) || strings.Contains(planName, "..") {
		writeError(w, http.StatusBadRequest,
			"invalid plan name: must be a file name inside the plan directory, not a path")
		return
	}
	planPath := filepath.Join(s.cfg.PlanDir, planName)
	pl, err := plan.Load(planPath)
	if err != nil {
		// A plan that fails to load must refuse, not fall back to scanning the
		// store - that fallback is exactly the non-reproducible behavior this
		// comment just ruled out.
		//
		// The client-facing message must NOT be built from err.Error(): plan.Load
		// re-embeds the resolved absolute path inside its own error text (a
		// *PathError from os.ReadFile reads "open <planPath>: no such file or
		// directory"; its own validation errors are fmt.Errorf("plan %s: ...",
		// path)). Simply dropping an explicit "+planPath" concatenation, as an
		// earlier revision of this handler did, does NOT stop the path from
		// reaching the caller - it was still inside err.Error() the whole time.
		// Given the same unauthenticated-loopback threat model as the traversal
		// check above (any page in the operator's browser can hit this
		// endpoint), the response must be built ONLY from the plan name the
		// caller already supplied, never from anything plan.Load says about
		// where it looked. The full error, path included, is still valuable for
		// debugging - it just belongs server-side, in the log, not in the HTTP
		// response.
		fmt.Printf("uiserver: loading plan %s: %v\n", planPath, err)
		writeError(w, http.StatusBadRequest,
			"cannot load plan \""+planName+"\": no such plan in the plan directory, or it is not a valid plan file")
		return
	}

	// Finding 1's fix: an unparseable max_spread_pct must refuse rather than
	// silently keep the plan's default. Aggregate.Valid (internal/score) is
	// computed FROM this threshold, so a value that silently reverts to the
	// default changes whether a workload's runs count toward the score at
	// all - a wrong number standing in for a rejected request, which is
	// exactly the "fail toward a number" failure mode this project forbids.
	maxSpread := pl.MaxSpreadPct
	if v := q.Get("max_spread_pct"); v != "" {
		f, err := strconv.ParseFloat(v, 64)
		if err != nil {
			writeError(w, http.StatusBadRequest,
				"max_spread_pct "+strconv.Quote(v)+" is not a number: "+err.Error())
			return
		}
		maxSpread = f
	}

	// An explicit ?workload= (one or more) still wins over the plan, for the
	// ad hoc "just this workload" question - the plan is the default, not a
	// mandate. It supplies BARE workload ids: a query parameter has no way
	// to spell a settings/cache_warmed/primed constraint, so an override
	// becomes a plan.Workload{ID: id} whose Filter() is the zero Filter,
	// same as `push --workloads` on the CLI (see cmd/rigbench/push.go). On a
	// corpus where that workload has more than one comparable population,
	// this override can therefore legitimately hit the 409 below - that is
	// the same trade the CLI makes, not a bug introduced here.
	//
	// Without an override, wls is pl.Workloads directly rather than a
	// re-derived bare list: each entry carries whatever
	// settings/cache_warmed/primed constraint the plan file gave it (see
	// plan.Workload), so a plan that pins a population - the way
	// plans/*.yaml can since Task 6 - is honored by this endpoint exactly as
	// it is by `rigbench score`.
	wls := pl.Workloads
	if ws := q["workload"]; len(ws) > 0 {
		wls = make([]plan.Workload, len(ws))
		for i, id := range ws {
			wls[i] = plan.Workload{ID: id}
		}
	}
	// workloadIDs is the plain name list this handler echoes back in
	// scoreResponse.Workloads (see its comment: a client needs to know WHICH
	// workloads were requested, not just the profile that resulted). It is
	// derived from wls, whichever source won above, so the echoed list
	// always matches what was actually asked of profile.Build.
	workloadIDs := make([]string, len(wls))
	for i, w := range wls {
		workloadIDs[i] = w.ID
	}

	st, err := s.openStore()
	if err != nil {
		logAndRefuse(w, "opening the run index at "+s.cfg.StorePath, err,
			"cannot open the run index; see the server log for detail")
		return
	}
	defer st.Close()

	// Loaded fresh on every request, never cached on Server or Config: this
	// process is long-running (an operator can leave `rigbench ui` open for
	// an entire session), and `rigbench score` and this endpoint are two
	// independent doors onto the same corpus. An operator who quarantines a
	// bundle mid-session through the CLI must see it excluded on their very
	// next request here, without restarting the server first - a cached set
	// would keep serving exactly the contaminated figures quarantine exists
	// to keep out, for as long as the process happened to stay up. That is
	// the gap this task closes: before this change, Options.Quarantine below
	// was left at its zero value unconditionally, so this endpoint excluded
	// nothing regardless of what the operator had quarantined via the CLI.
	// A directory read of a handful of small YAML files once per score
	// request is the acceptable cost for closing it - openStore just above
	// already makes the same per-request trade-off for the run index, for
	// the same reason.
	quar, err := quarantine.Load(s.quarantineDir())
	if err != nil {
		// quarantine.Load treats a malformed entry as a hard error rather
		// than skipping it (see quarantine.go's LoadWith: "skipping it would
		// let a contaminated bundle score silently because of a typo"). This
		// handler must not weaken that guarantee by falling back to an empty,
		// exclude-nothing Set on error - that fallback would reintroduce
		// exactly the failure this task exists to close, just behind a
		// different trigger (a bad entry file instead of an unset field). The
		// underlying error re-embeds the offending file's path (parseEntry's
		// %q formatting of `where`), so per logAndRefuse's contract it is
		// logged, never echoed to the caller.
		logAndRefuse(w, "loading quarantine entries from "+s.quarantineDir(), err,
			"cannot load quarantine entries; the score was refused rather than served without them; see the server log for detail")
		return
	}

	// RequiredPasses comes from the same resolved plan the workload list and
	// max_spread_pct already come from (pl, loaded above) - the plan is the
	// one place this handler and `rigbench score` both read a pass floor
	// from, so there is no second, independent notion of "enough passes" for
	// the two to disagree about.
	//
	// wls (built above, from pl.Workloads or an explicit ?workload=
	// override) now carries each workload's own settings/cache_warmed/primed
	// constraint straight through to profile.Build, rather than flattening
	// every entry into a bare plan.Workload{ID: ...} the way this handler
	// used to. A workload whose corpus still spans more than one comparable
	// population after that constraint is applied refuses below; a plan
	// entry that pins one - the way plans/*.yaml can since Task 6 - now
	// actually narrows it here too.
	p, err := profile.Build(st, q.Get("device"), q.Get("platform"), baseline, basePlat, wls,
		score.Options{MaxSpreadPct: maxSpread, RequiredPasses: pl.Passes, Quarantine: quar})
	if err != nil {
		var amb *store.AmbiguousPopulationError
		if errors.As(err, &amb) {
			// 409, not 500: the request is well-formed and the index is
			// healthy - the question just does not have one answer until the
			// caller says which population they mean. Same shape as the
			// device-claimed 409 handleLaunch already returns for a refused
			// preflight (see launch.go).
			//
			// err.Error() - the WRAPPED error, not amb.Error() - is what gets
			// forwarded. profile.Build wraps a baseline-side
			// AmbiguousPopulationError with "baseline %s/%s: %w" (see
			// profile.go) precisely so an operator can tell "your index is
			// ambiguous" from "the baseline's index is ambiguous"; amb.Error()
			// is the unwrapped inner error, so forwarding it here would strip
			// that prefix right back off before it reaches the UI. The %w wrap
			// only prepends text before describePopulation's per-population
			// lines (internal/store/store.go), so err.Error() still starts with
			// an intro line followed by "  "-prefixed population lines - the
			// shape parseAmbiguousPopulations
			// (internal/uiserver/web/src/api/schemas.ts) expects - it is just
			// that intro line that now optionally carries a "baseline dev/plat:
			// " prefix.
			//
			// It is otherwise safe to forward for the same reason the plain
			// BadRequest branch below already forwards profile.Build's other
			// errors: describePopulation (internal/store/store.go) builds it
			// only from the workload id the caller supplied and Population
			// values decoded from settings_key - operator-authored setting
			// strings recorded at capture time - plus, now, the baseline's
			// device/platform ids, which are the same caller-supplied
			// identifiers already in this request's own query params. None of
			// it is a filesystem path. It is still attacker-reachable text on
			// this unauthenticated loopback server (any page open in the
			// operator's browser can read it), so it goes through writeJSON's
			// json.Encoder like every other response body, which HTML-escapes
			// it the same way - no separate escaping step is added here
			// because none of this package's other handlers add one for their
			// own operator-authored text either.
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		// profile.Build's remaining errors are composed from device/platform
		// ids the caller supplied and this package's own text - no paths - so
		// this one is safe to forward, and it is the refusal the operator
		// needs to read.
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	// Validate before serving. `rigbench score` does exactly this before it
	// prints, with the comment "a profile that does not satisfy the published
	// contract must never leave the tool, even to a terminal" - and an HTTP
	// response is a far wider door than a terminal, since a client will parse
	// and forward what it gets. This check exists to catch exactly the kind of
	// drift where a struct field outruns the published schema: score.Aggregate.
	// MultiRegime was that case until `multi_regime` was added to
	// profile.schema.json (see its properties), at which point both this
	// endpoint and the CLI started validating a multi-regime aggregate cleanly.
	// A multi-regime run's rig_index is therefore served like any other valid
	// aggregate's - ComputeAxes does not read MultiRegime, so it does not gate
	// the axes or the index - with the flag itself carried in the response so
	// an operator can see the capture was multi-regime. The guard here is what
	// keeps the NEXT unschema'd field from repeating that gap silently. Marshal
	// once and validate those exact bytes, so what is checked is what is
	// written, not a re-encoding of it.
	doc, err := json.Marshal(p)
	if err != nil {
		logAndRefuse(w, "marshaling the profile for validation", err,
			"cannot serialize the profile for this request; see the server log for detail")
		return
	}
	if err := schema.ValidateProfile(doc); err != nil {
		// The validation error names JSON pointers, not filesystem paths, but
		// it is still the schema library's own text about internal structure -
		// the operator reads it from the log, the client is told only that the
		// profile was refused. 500, not 400: the request was answerable and
		// the failure is on this side of the boundary.
		logAndRefuse(w, "profile failed schema validation, refusing to serve it", err,
			"the profile built for this request does not satisfy the published profile schema and was refused rather than served; see the server log for detail")
		return
	}
	writeJSON(w, http.StatusOK, scoreResponse{Profile: p, Workloads: workloadIDs})
}
