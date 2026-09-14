package uiserver

import (
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

// LaunchRequest is what the UI asks for.
//
// BuildID, Settings and CacheWarmed close a gap documented in
// docs/ui-api.md: a run started through POST /api/runs used to be unable to
// pass `rigbench gamerun` any of --build-id, --settings or --cache-warmed at
// all, which meant every run this endpoint started produced an aggregate
// internal/score/aggregate.go marks INVALID (cache_warmed defaults false) and
// a bundle couchrig refuses to approve (no steam_build_id) - a run that could
// never count, no matter how clean the hardware. The fix is additive only:
// it gives the operator a way to make these three claims through the API,
// exactly as `rigbench gamerun`'s own flags do; it does NOT change any
// default, infer a value, or make cache_warmed true by default. A cold-cache
// run must still show up as cold - see cacheWarmed's flag help in
// cmd/rigbench/gamerun_cmd.go: "it is a claim, not a measurement."
type LaunchRequest struct {
	Device string `json:"device"` // registry alias, e.g. "steammachine"
	Game   string `json:"game"`   // recipe id, e.g. "alien-isolation"

	// Ladder is a settings-sweep path on the DEVICE, not the controller. It is
	// OPTIONAL here for the same reason it is conditionally required in
	// cmd/rigbench/gamerun_cmd.go: a recipe whose Kind is fixed_route drives a
	// route, not a ladder, and never reads this value at all (the fixed_route
	// path takes Settings, below, as its claim instead). This package holds no
	// benchmark logic of its own (see server.go's package doc) and does not
	// re-derive which recipes are fixed_route, so it does not enforce "ladder
	// required for THIS game" here; the remote `rigbench gamerun` still
	// enforces that itself, exactly as it would for an operator typing the
	// command by hand with no --ladder. What this validates is only that a
	// SUPPLIED ladder looks like a safe relative path - see ladderPattern.
	Ladder string `json:"ladder"`

	// BuildID is the Steam appmanifest "buildid" the operator is asserting for
	// this run, stamped as steam_build_id for provenance. It is REQUIRED for a
	// couchrig row to be approved on any format that does not self-report its
	// own build (alien-isolation, source-timedemo, mangohud) - see --build-id's
	// help in cmd/rigbench/gamerun_cmd.go - but is left optional at this layer,
	// same as the CLI flag itself: a request that omits it is an incomplete
	// run, not a malformed one, and downstream provenance is what actually
	// enforces "required for approval", not this API.
	BuildID string `json:"build_id"`

	// Settings is a comma-separated key=value graphics-settings claim for a
	// fixed_route recipe (see --settings's help in cmd/rigbench/gamerun_cmd.go
	// and parseSettings in cmd/rigbench/import.go, whose grammar this mirrors).
	// It is the loosest field this API accepts - see settingsPattern - because
	// it legitimately needs "=" and "," to express more than one setting.
	Settings string `json:"settings"`

	// CacheWarmed affirms the shader cache was already populated before these
	// passes, e.g. by a discarded warm-up run. Its zero value is false, which
	// is the CORRECT and INTENTIONAL default: a cold-cache run under-reports,
	// and internal/score/aggregate.go marks any aggregate containing a
	// cache_warmed=false pass invalid. This field must NEVER be defaulted to
	// true or inferred from anything - it is a claim only the operator can
	// make, exactly as the CLI flag's own help says. Being a bool, not a
	// string, it also carries no injection surface at all: there is no
	// charset to validate, because "true"/"false" never reach a shell - see
	// buildLaunch, which adds the bare `--cache-warmed` flag only when this is
	// true and omits it entirely otherwise (the CLI flag itself takes no
	// argument).
	CacheWarmed bool `json:"cache_warmed"`
}

// LaunchResult is what the UI needs to follow the run afterwards: the run id,
// and nothing else.
//
// It used to also carry StatusFile, the ABSOLUTE path of the run's status file
// on the device (e.g. /home/deck/rigbench-work/status-7zip-1785785553.json),
// which was serialized into every 202 body. That is the same absolute-path
// disclosure the CONTRACT FOR IMPLEMENTERS block below forbids in an ERROR,
// except it happened on the SUCCESS path - unguarded, and far more often. It
// disclosed the device's remote user and working directory to any page open in
// the operator's browser (this server is unauthenticated loopback; see
// server.go's localCallerOnly). Nothing consumed it: handleRunEvents recomputes
// the identical path from the run id inside the SSH driver, and no client in
// this repo or in docs/ui-api.md ever read status_file. The launch response
// now hands back the EVENTS URL instead (see launchResponse) - a pointer into
// this API, not into the device's filesystem.
type LaunchResult struct {
	RunID string `json:"run_id"`
}

// launchResponse is the 202 body. It is deliberately a separate type from
// LaunchResult: LaunchResult is what a Launcher IMPLEMENTATION knows (it
// started something and it has an id), while events_path is a fact about this
// HTTP API's own route table, which no SSH driver should have to know or be
// trusted to compose. Keeping them apart is also what stops a future
// implementer from "helpfully" putting a device-side path back into the
// response: the wire shape is defined here, next to the handler, not in the
// driver.
type launchResponse struct {
	RunID string `json:"run_id"`
	// EventsPath is a path within this API, not a filesystem path - the client
	// opens an EventSource on it to follow the run.
	EventsPath string `json:"events_path"`
}

// Launcher starts a detached run on a device and reports its health.
//
// It is an interface for two reasons. First, testability: every handler in this
// package runs under httptest with a fake, so no test needs a device. Second,
// and more important, it keeps the ONLY hardware-touching code in one small
// implementation (ssh.go) instead of spread through HTTP handlers - the console
// is an adapter, and a run is still launched by the same `rigbench gamerun`
// the operator would type by hand.
//
// Doctor runs `rigbench doctor --json` on the device and returns its report
// verbatim. It is on this interface rather than its own because it is the same
// seam - "talk to a device" - and because the UI's preflight needs both before
// it may enable a launch button.
//
// CONTRACT FOR IMPLEMENTERS (this is not decoration - read it before wiring up
// the SSH driver): every error returned by Launch or Doctor is written to the
// HTTP response VERBATIM, via err.Error(), to an endpoint this server exposes
// on loopback with NO authentication - so the string is exposed to any page
// open in the operator's browser, not just the operator themselves (see
// server.go's listenAddr comment for that threat model). Task 2 already had
// to fix this exact leak once, for a filesystem path embedded in a plan-load
// error; that mistake must not be repeated here as Task 5 wraps real exec
// failures and remote stderr. Concretely, an implementation of this interface
// MUST NOT return an error whose message contains: a raw stderr/stdout capture
// from the remote command, an absolute filesystem path (local or remote), or
// any other string the implementation did not deliberately compose FOR an
// operator to read. Sanitize/rewrap at the point the exec or SSH error is
// produced, inside the implementation - never rely on a handler in this
// package to do it, because handleLaunch and handleDoctor forward the error
// text unexamined by design (that forwarding is what lets the UI show WHICH
// device-side check failed).
//
// The same rule binds the SUCCESS path, and review found that half was the one
// actually being broken: LaunchResult is serialized to the client on every
// accepted launch, so it may carry ONLY values safe to publish to that same
// audience. It is one field - the run id - for exactly that reason; do not add
// a remote path, a command line, or a host detail to it. If a client needs a
// handle on the run, it is a route in this API (see launchResponse), never a
// location on the device.
type Launcher interface {
	Launch(req LaunchRequest) (LaunchResult, error)
	Doctor() (json.RawMessage, error)
}

// deviceGamePattern is deliberately narrow: it is the charset for the "device"
// and "game" fields (a registry alias and a recipe id respectively). Neither
// field is free text - Task 5's SSH driver interpolates both into a remote
// shell command run on the benchmark device, so ANY value reaching that point
// is a command-injection vector, not just a display string. Restricting to
// alphanumerics, dash, underscore and dot up front means the shell driver
// never has to re-derive "is this safe" from a value that already passed
// through here; it also happens to match every alias and recipe id this
// project actually uses (e.g. "steammachine", "alien-isolation").
//
// The leading character is anchored to `[A-Za-z0-9]` - NOT the same class as
// the rest of the token - so a value cannot begin with "-". This is a
// distinct vulnerability from the metacharacter exclusion above: a shell
// metacharacter makes a value part of a DIFFERENT command, but a leading
// dash makes a value look like a FLAG to whatever program (ssh, the remote
// `rigbench` binary, a shell builtin) receives it as a bare token - "--
// version" or "-4" parse as options, not data, regardless of quoting. No
// real device alias or recipe id in this project starts with "-", so this
// costs nothing legitimate.
var deviceGamePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)

// ladderPattern is the same idea as deviceGamePattern but for a path-like
// value: ladder files live under a subdirectory on the device (e.g.
// "plans/alien-1440p.yaml"), so "/" must be allowed where it is not for
// device/game. Everything a shell treats specially - $ ` ; | & < > ( ) " ' *
// ? ~ ! # whitespace and newlines - is still excluded, and "..". is rejected
// separately below since a character class can't express "no ../ segment".
// The leading character is anchored the same way as deviceGamePattern, for
// the same argument-injection reason - a ladder value need not even contain
// "/" to be accepted by the wider class, so "--evil-flag" would otherwise
// pass this pattern just as easily as a real ladder path does.
//
// What this pattern (plus the "no leading /, no .." checks below) is FOR
// changed after a real-hardware failure: Task 5's buildLaunch now joins
// req.Ladder onto the device's RemoteWork directory with path.Join (see
// buildLaunch's own comment in ssh.go for the full story - a verbatim
// relative ladder could not resolve under `systemd-run --user`, which sets
// no WorkingDirectory, and a verbatim absolute one was already rejected here,
// so there used to be no legal value at all). With that join in place, this
// is no longer just "does the string look like a sane path" - it is the ONLY
// thing standing between req.Ladder and gamerun.LoadLadder reading a file
// OUTSIDE RemoteWork on the device: a leading "/" would escape the join
// target outright (path.Join("/work", "/etc/passwd") is "/work/etc/passwd",
// which is still contained, but validateLaunchRequest rejects the leading
// slash before buildLaunch ever runs, so this is defence in depth, not the
// only line), and a ".." segment would walk back out of RemoteWork after the
// join. Do not loosen either check because the join makes them look
// redundant - the join is what gives them their job.
var ladderPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/-]*$`)

// buildIDPattern is digits only - strictly narrower than deviceGamePattern,
// deliberately. Every value this field carries IS the Steam appmanifest
// "buildid" (see LaunchRequest.BuildID and --build-id's own help in
// cmd/rigbench/gamerun_cmd.go: even a format that does not self-report its
// OWN build, like alien-isolation, is still being stamped with STEAM's
// numeric buildid, not a free-form vendor string), so unlike device/game/
// ladder this field's real-world domain has no legitimate use for a letter,
// a dot, a dash, or anything else a shell or the remote `rigbench` binary
// could mistake for something other than data. A charset of "digits only"
// also makes the leading-dash argument-injection guard the other patterns
// need an explicit anchor for fall out for free: no string made entirely of
// digits can ever begin with "-".
var buildIDPattern = regexp.MustCompile(`^[0-9]+$`)

// settingsPattern is the loosest charset this API accepts, and that is a
// deliberate, narrow widening, not an oversight. LaunchRequest.Settings must
// express a comma-separated list of key=value pairs (see parseSettings in
// cmd/rigbench/import.go, whose grammar this mirrors), so "=" and "," both
// have to be legal - device/game/ladder never need either. Everything else
// stays as restrictive as those fields: only letters, digits, dot, dash,
// underscore, "=" and "," are permitted, which excludes every shell
// metacharacter ($ ` ; | & < > ( ) " ' * ? ~ ! #), all whitespace, and
// newlines - so a caller cannot smuggle a second command or a flag-like
// token INSIDE a key or a value. The leading character is anchored to
// `[A-Za-z0-9]` for the same reason as every other pattern in this file: a
// value beginning with "-" would otherwise reach buildLaunch's `--settings`
// flag looking like a different flag entirely, regardless of what follows
// it. This does not re-implement parseSettings' semantic checks (duplicate
// keys, empty pairs, empty values) here - that would be this package
// inventing benchmark logic of its own (see server.go's package doc); the
// remote `rigbench gamerun`/`import` already rejects those the same way it
// would for an operator typing --settings by hand, and this layer's job
// stops at "is this safe to hand to a shell as one token."
var settingsPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._=,-]*$`)

// validateLaunchRequest is the ONLY gate between an HTTP body and a value that
// Task 5 will place inside a remote shell command. It runs in two passes:
// first "is anything missing" (mirrors the CLI's own required-flag checks),
// then "does what's present look like a shell payload rather than an
// identifier or path". Both passes must complete, and the launcher must not
// be called, before any hardware is touched - this is the "fail toward no
// number" rule applied at the launch boundary.
//
// Device and Game are the only fields REQUIRED here. Ladder, BuildID,
// Settings and CacheWarmed are all optional at this layer for the same
// reason: each is conditionally required (or not) by the remote
// `rigbench gamerun`/couchrig, based on the recipe's kind or on whether the
// operator can truthfully make the claim at all - logic this package does
// not hold a copy of (see server.go's package doc) and must not start
// holding one of here. What this function still guarantees, for every field
// that IS present, is that it cannot reach the shell driver looking like
// anything other than the identifier, path or key=value list it claims to
// be.
func validateLaunchRequest(req LaunchRequest) []string {
	var problems []string

	var missing []string
	if strings.TrimSpace(req.Device) == "" {
		missing = append(missing, "device")
	}
	if strings.TrimSpace(req.Game) == "" {
		missing = append(missing, "game")
	}
	if len(missing) > 0 {
		return []string{"missing required field(s): " + strings.Join(missing, ", ")}
	}

	if !deviceGamePattern.MatchString(req.Device) {
		problems = append(problems, "device must start with a letter or digit and contain only letters, digits, dot, dash, or underscore")
	} else if strings.Contains(req.Device, "..") {
		// device and game are documented as bare identifiers, not paths - but
		// their charset permits dots, so a value of exactly ".." or "..."
		// matches deviceGamePattern cleanly. That premise (identifier, not
		// path) may not survive Task 5 if either field is ever used to build
		// a per-device or per-game remote directory name, so it is rejected
		// here defensively, the same way it already is for ladder below.
		problems = append(problems, "device must not contain \"..\"")
	}
	if !deviceGamePattern.MatchString(req.Game) {
		problems = append(problems, "game must start with a letter or digit and contain only letters, digits, dot, dash, or underscore")
	} else if strings.Contains(req.Game, "..") {
		problems = append(problems, "game must not contain \"..\"")
	}

	// Ladder is validated ONLY when supplied - see LaunchRequest.Ladder and
	// this function's own doc comment for why it is not in the missing-field
	// pass above.
	if req.Ladder != "" {
		if !ladderPattern.MatchString(req.Ladder) {
			problems = append(problems, "ladder must start with a letter or digit and contain only letters, digits, dot, dash, underscore, or /")
		} else if strings.Contains(req.Ladder, "..") {
			// Caught separately from the charset above: ".." is made of
			// otherwise-legal characters, so only a substring check (not the
			// pattern) can reject a traversal segment like
			// "plans/../../etc/passwd" while still allowing a legitimate
			// dotted file name like "alien-1440p.yaml".
			problems = append(problems, "ladder must not contain \"..\"")
		} else if strings.HasPrefix(req.Ladder, "/") {
			// Ladder is documented as a path ON THE DEVICE; a leading "/" turns
			// it from "relative to wherever gamerun looks" into "absolute path
			// anywhere on that device's filesystem", which is more reach than a
			// ladder file needs.
			problems = append(problems, "ladder must be a relative path, not absolute")
		}
	}

	// BuildID and Settings are likewise validated only when supplied - see
	// buildIDPattern/settingsPattern for what each charset permits and why.
	if req.BuildID != "" && !buildIDPattern.MatchString(req.BuildID) {
		problems = append(problems, "build_id must be the Steam appmanifest buildid: digits only")
	}
	if req.Settings != "" && !settingsPattern.MatchString(req.Settings) {
		problems = append(problems, "settings must start with a letter or digit and contain only letters, digits, dot, dash, underscore, \"=\", or \",\"")
	}

	return problems
}

// handleDoctor proxies the device's own doctor report. The report is passed
// through UNMODIFIED: doctor already decides what passes and what fails, and
// re-interpreting it here would be exactly the logic leak this package exists
// to avoid.
func (s *Server) handleDoctor(w http.ResponseWriter, r *http.Request) {
	if s.cfg.Launcher == nil {
		writeError(w, http.StatusServiceUnavailable,
			"this server has no device configured; it cannot run doctor")
		return
	}
	report, err := s.cfg.Launcher.Doctor()
	if err != nil {
		// A failing doctor is a legitimate answer about the device, not a
		// server fault - the UI renders WHICH check failed.
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(report)
}

func (s *Server) handleLaunch(w http.ResponseWriter, r *http.Request) {
	if s.cfg.Launcher == nil {
		writeError(w, http.StatusServiceUnavailable,
			"this server has no launcher configured; it can browse results but not start runs")
		return
	}

	var req LaunchRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "request body is not valid JSON: "+err.Error())
		return
	}

	// Validate BEFORE calling the launcher: nothing may touch hardware on an
	// incomplete OR malformed request. device/game/ladder/build_id/settings
	// are all about to be interpolated into a remote shell command by Task 5's
	// SSH driver, so "malformed" includes shell metacharacters and path
	// escapes, not just emptiness.
	if problems := validateLaunchRequest(req); len(problems) > 0 {
		writeError(w, http.StatusBadRequest, strings.Join(problems, "; "))
		return
	}

	res, err := s.cfg.Launcher.Launch(req)
	if err != nil {
		// 409, not 500: a refused preflight (wrong session mode, failing
		// doctor) is a legitimate answer about the device's state, not a
		// server fault. The message is the operator's actionable text.
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	// 202: the run is detached and outlives this request by design.
	//
	// The run id is escaped into the events path rather than concatenated: it
	// is composed by the Launcher, and while the SSH driver builds it from an
	// already-validated game id, this handler does not get to assume which
	// implementation answered. url.PathEscape keeps the value one path segment
	// no matter what it contains.
	writeJSON(w, http.StatusAccepted, launchResponse{
		RunID:      res.RunID,
		EventsPath: "/api/runs/" + url.PathEscape(res.RunID) + "/events",
	})
}
