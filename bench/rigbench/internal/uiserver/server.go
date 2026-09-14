// Package uiserver is an HTTP adapter over rigbench's existing packages, so a
// GUI can be a CLIENT of rigbench rather than a reimplementation of it.
//
// The invariant to review against: this package holds NO benchmark logic. It
// parses requests, calls store/profile/gamerecipe/route/plan, and marshals the
// result. If the API can do something the CLI cannot, logic has leaked into the
// wrong layer and belongs back in internal/.
//
// Effects that touch real hardware - launching a run on a device over SSH,
// polling a remote status file - sit behind the Launcher and StatusSource
// interfaces so every handler here is testable with httptest and a fake, with
// no device present.
package uiserver

import (
	"encoding/json"
	"fmt"
	"mime"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Launcher is the hardware-touching seam referenced by Config below; its real
// shape (Launch + Doctor) lives in launch.go, next to the handlers that use it.
//
// StatusSource is the other seam: it polls a run's live status (e.g. a remote
// status file over SSH) without the handler needing to know how that polling
// works. Its real shape (Read) lives in events.go, next to the handler that
// uses it.
//
// Config is everything the server needs. Paths mirror the CLI's flags so the
// API and the CLI can never disagree about where recipes or the store live.
type Config struct {
	RecipeDir   string
	RouteDir    string
	PlanDir     string
	StorePath   string
	DevicesPath string // usually ~/.rigbench/devices.json

	// QuarantineDir names the directory of bundle-exclusion entries, mirroring
	// `rigbench score`'s --quarantine flag (cmd/rigbench/main.go). Empty is a
	// valid, common value: it means "use the default", not "no quarantine
	// directory configured" - see Server.quarantineDir in runs.go for the
	// default this falls back to. That default lookup happens per request,
	// not here at Config construction time, because StorePath itself can
	// still be relative or otherwise not fully resolved when a Config
	// literal is built (every test in this package does exactly that).
	QuarantineDir string

	// Launcher and Status are the two hardware-touching seams. Nil is valid:
	// the endpoints that need them return 503 rather than panicking, so a
	// read-only server (browsing a corpus on a machine with no devices) works.
	Launcher Launcher
	Status   StatusSource
}

// Server adapts rigbench to HTTP.
type Server struct{ cfg Config }

// New returns a Server. It does no I/O - handlers read from disk per request,
// so an operator editing a recipe does not have to restart the server.
func New(cfg Config) *Server { return &Server{cfg: cfg} }

// listenAddr is split out so the loopback-only rule is unit-testable. It is
// NOT configurable: this server starts processes on real hardware and has no
// authentication, so binding anywhere else would expose that to the LAN.
func listenAddr(port int) string { return fmt.Sprintf("127.0.0.1:%d", port) }

// ListenAndServe starts the server on loopback.
//
// It builds an explicit http.Server rather than calling http.ListenAndServe,
// which uses a zero-value server with NO timeouts at all. ReadHeaderTimeout is
// the one that matters here: without it a client that opens a connection and
// dribbles header bytes forever pins a goroutine indefinitely, and this
// process is not just a web server - each live connection to
// /api/runs/{id}/events makes it poll a REAL DEVICE over SSH every couple of
// seconds. Cheap-to-open, never-closing connections are therefore cheap-to-open
// remote work on the machine under measurement.
//
// WriteTimeout is deliberately NOT set: SSE streams here are long-lived by
// design (a run can take many minutes), and a write deadline would cut the
// stream mid-run - which the client would see as a run that stopped reporting,
// the exact ambiguity between "finished" and "we lost sight of it" that the
// status contract exists to remove. IdleTimeout is likewise left alone so a
// browser's keep-alive connection is not churned between polls.
func (s *Server) ListenAndServe(port int) error {
	srv := &http.Server{
		Addr:              listenAddr(port),
		Handler:           s.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	return srv.ListenAndServe()
}

// Handler builds the route table, wrapped in the local-caller gate (see
// localCallerOnly). The gate wraps the mux rather than being repeated per
// route so that a route added later cannot forget it - "start a benchmark on
// real hardware" must not be one missing line away from being reachable by any
// page in the operator's browser.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/devices", s.handleDevices)
	mux.HandleFunc("GET /api/games", s.handleGames)
	mux.HandleFunc("GET /api/plans", s.handlePlans)
	mux.HandleFunc("GET /api/routes", s.handleRoutes)
	mux.HandleFunc("GET /api/runs", s.handleRuns)
	mux.HandleFunc("GET /api/runs/{id}", s.handleRunDetail)
	mux.HandleFunc("GET /api/runs/{id}/events", s.handleRunEvents)
	mux.HandleFunc("GET /api/score", s.handleScore)
	mux.HandleFunc("POST /api/runs", s.handleLaunch)
	mux.HandleFunc("POST /api/doctor", s.handleDoctor)
	mux.Handle("GET /", staticHandler())
	return localCallerOnly(mux)
}

// localCallerOnly is the CSRF and DNS-rebinding gate for the WHOLE API.
//
// The threat it closes, reproduced by review against the pre-fix code: a page
// on any website the operator has open can POST to http://127.0.0.1:7777/api/
// runs with a plain HTML <form enctype="text/plain">, which the browser sends
// with NO preflight (text/plain is a CORS-safelisted request Content-Type) and
// with a body of `{"device":"...","game":"...","ladder":"..."}=\r\n`. Go's
// json.Decoder decodes the leading object and stops, ignoring the trailing
// `=\r\n` the form appends - so the run STARTED, on real hardware, at the
// request of a page the operator never trusted. POST /api/doctor needed no
// body at all. "Binds loopback, so only the operator can reach it" was never
// true of a browser; that is what this gate now enforces.
//
// Three independent checks, in order, each closing something the others do not:
//
//  1. Host must be loopback. A cross-origin form posts to whatever hostname it
//     likes, and DNS rebinding lets an attacker's own name resolve to
//     127.0.0.1 - at which point the browser considers the attacker's page
//     same-origin with this server and CAN read the responses. The Host header
//     still says attacker.example, so checking it closes rebinding for the GET
//     endpoints too (which otherwise disclose the device registry, the run
//     index and every score).
//
//  2. Origin, when present, must be a loopback origin. An ABSENT Origin is
//     accepted on purpose: curl, an editor's REST client and a local GUI's own
//     same-origin GETs send none. A browser sends Origin on every cross-origin
//     POST and on every fetch()/XHR it treats as CORS - so "present and not
//     loopback" is exactly "a page somewhere else is calling this API".
//
//     It does NOT send one on every cross-origin request, and the difference
//     is not academic: a no-cors subresource load - <img src>, <script src>,
//     a stylesheet - is a cross-origin GET that carries no Origin header at
//     all, so it passes this check by falling into the same "absent" branch
//     curl does. That is precisely the hole behind the documented GET
//     work-amplification residual (see docs/ui-api.md and SESSION-STATE.md):
//     an <img> pointed at /api/runs/{id}/events makes this server ssh + cat
//     the device under test on a poll loop for as long as the tag is on the
//     page. The page cannot READ any of it (no Access-Control-Allow-Origin is
//     ever sent, and check 1 still stops rebinding), so this remains an
//     amplification residual rather than a disclosure one - but writing
//     "browsers always send Origin" here would claim a coverage this check
//     does not have.
//
//  3. POST must be Content-Type: application/json. application/json is NOT a
//     CORS-safelisted request Content-Type, so requiring it forces a preflight
//     that a cross-origin page cannot satisfy (this server sends no
//     Access-Control-Allow-Origin at all). That single requirement kills the
//     form-based path above by itself; it is kept alongside the other two
//     because defence in depth here costs one header on legitimate clients.
//
// The refusal is 403 with a message that names what to fix and nothing else -
// no paths, no configuration values, in keeping with the rest of this package.
func localCallerOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !isLoopbackHostPort(r.Host) {
			writeError(w, http.StatusForbidden,
				"refused: this API answers only requests addressed to 127.0.0.1, [::1] or localhost; the Host header names something else")
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" && !isLoopbackOrigin(origin) {
			writeError(w, http.StatusForbidden,
				"refused: cross-origin request; this API has no authentication and may only be called from a loopback origin or from a local tool that sends no Origin header")
			return
		}
		if r.Method == http.MethodPost && !isJSONContentType(r.Header.Get("Content-Type")) {
			writeError(w, http.StatusForbidden,
				"refused: POST to this API requires Content-Type: application/json")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// isLoopbackHostPort reports whether an authority (Host header or an origin's
// host component) names this machine's loopback interface.
//
// The port is ignored - the server already knows which port it is listening on
// and a mismatched one simply would not have reached this process - so only
// the host part is judged. net.SplitHostPort is tried first and its failure is
// meaningful rather than fatal: it errors for a bare host with no port
// ("localhost"), and for a bare IPv6 literal ("::1", "too many colons"), both
// of which are legitimate Host values, so the fallback strips any IPv6
// brackets and judges what is left.
//
// The IP case uses net.IP.IsLoopback rather than string equality with
// "127.0.0.1", so 127.0.0.2 and ::ffff:127.0.0.1 are handled as the loopback
// addresses they are. That is not a widening of the threat model: a hostile
// page cannot make a browser send a Host header it did not resolve, and a name
// that resolves INTO 127.0.0.0/8 still carries its own name in the header,
// which is what check 1 rejects.
func isLoopbackHostPort(hostport string) bool {
	if hostport == "" {
		return false
	}
	host := hostport
	if h, _, err := net.SplitHostPort(hostport); err == nil {
		host = h
	} else {
		host = strings.TrimSuffix(strings.TrimPrefix(host, "["), "]")
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// isLoopbackOrigin judges an Origin header. An origin is a scheme+host+port
// triple, never a path, so it is parsed rather than pattern-matched: the
// opaque origin "null" (what a sandboxed iframe or a file:// page sends) has no
// host and is refused, as is any scheme other than http/https - nothing
// legitimate calls this API from a custom scheme, and accepting one would
// accept whatever host component that scheme happened to carry.
func isLoopbackOrigin(origin string) bool {
	u, err := url.Parse(origin)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return false
	}
	return isLoopbackHostPort(u.Host)
}

// isJSONContentType accepts exactly application/json, with or without
// parameters (a browser or client that appends "; charset=utf-8" is still
// speaking JSON). It parses rather than prefix-matches so that
// "application/json-but-not-really" cannot slip through, and so that the
// CORS-safelisted types this check exists to exclude - text/plain,
// multipart/form-data, application/x-www-form-urlencoded - are refused no
// matter how they are decorated.
func isJSONContentType(v string) bool {
	if v == "" {
		return false
	}
	mediaType, _, err := mime.ParseMediaType(v)
	if err != nil {
		return false
	}
	return strings.EqualFold(mediaType, "application/json")
}

// writeJSON is the single response path, so Content-Type and encoding cannot
// drift between handlers.
func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		// The status line is already written, so this can only be logged.
		fmt.Printf("uiserver: encoding response: %v\n", err)
	}
}

// writeError keeps failures machine-readable. The message is the operator's
// actionable text, not a stack trace - the UI renders it directly.
func writeError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

// logAndRefuse is the split every internal failure in this package must take:
// the FULL detail (op names the operation and, deliberately, the path or
// directory involved; err is whatever the underlying package said) goes to the
// server's own log, and a message this package COMPOSED goes to the client.
//
// The rule it enforces is the same one the CONTRACT FOR IMPLEMENTERS blocks in
// launch.go and events.go state for the hardware seams, applied to the plain
// filesystem handlers, because review found the leak was never confined to the
// device path. `"…: "+err.Error()` is the pattern that leaks: every path this
// package reads is either absolute already (DevicesPath resolves through
// os.UserHomeDir, so it embeds the operator's username) or is re-embedded into
// the error text by the package that produced it (gamerecipe.Load,
// route.Load, plan.Load, store.Open all name the offending file). This server
// is unauthenticated loopback, so those strings are readable by any page open
// in the operator's browser - a filesystem and username disclosure for free.
//
// clientMsg must therefore be a literal, or built only from values the CALLER
// already supplied (handleScore's plan name is the model here). It must never
// be built from err.
func logAndRefuse(w http.ResponseWriter, op string, err error, clientMsg string) {
	fmt.Printf("uiserver: %s: %v\n", op, err)
	writeError(w, http.StatusInternalServerError, clientMsg)
}
