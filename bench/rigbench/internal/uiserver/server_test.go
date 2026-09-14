package uiserver

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/gamerun"
)

// localRequest builds the request an ORDINARY local client makes: addressed to
// 127.0.0.1, no Origin header (curl, an editor's REST client and a local GUI's
// own same-origin GETs all send none), and - for a POST - Content-Type:
// application/json.
//
// httptest.NewRequest defaults Host to "example.com", which localCallerOnly
// correctly refuses, so every test in this package goes through this helper
// rather than calling httptest.NewRequest directly. That is deliberate: it
// means the tests exercise the gate on every route on every call, and a test
// that wants to prove a HOSTILE request is refused has to say so explicitly
// (see server_test.go's CSRF cases), instead of a hostile shape sneaking in as
// the default.
func localRequest(method, target string, body io.Reader) *http.Request {
	r := httptest.NewRequest(method, target, body)
	r.Host = "127.0.0.1:7777"
	if method == http.MethodPost {
		r.Header.Set("Content-Type", "application/json")
	}
	return r
}

func TestHandlerServesJSONAndRejectsUnknownRoutes(t *testing.T) {
	srv := New(Config{})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/nope", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unknown route = %d, want 404", rec.Code)
	}
}

// The bind address is the security boundary: this server can start processes on
// real hardware and has no auth. It must never be reachable from the LAN.
func TestListenAddrIsLoopbackOnly(t *testing.T) {
	addr := listenAddr(7777)
	if !strings.HasPrefix(addr, "127.0.0.1:") {
		t.Fatalf("listenAddr = %q, want a 127.0.0.1 address - this server has no auth and must not be LAN-reachable", addr)
	}
}

// This is the reproduction from the final whole-branch review, verbatim: a
// cross-origin HTML <form enctype="text/plain"> targeting this API. It needs no
// JavaScript, no CORS permission and no preflight (text/plain is a
// CORS-safelisted request Content-Type), and the trailing "=\r\n" a form
// appends is ignored by json.Decoder, which stops at the end of the object. On
// the pre-fix code this answered 202 and STARTED A BENCHMARK ON REAL HARDWARE
// at the request of a page the operator never trusted.
//
// The assertion that matters most is not the status code: it is that the
// launcher was never called. A 403 that still touched the device would be no
// fix at all.
func TestCrossOriginFormPostCannotStartARun(t *testing.T) {
	fl := &fakeLauncher{}
	srv := New(Config{Launcher: fl})

	body := strings.NewReader(`{"device":"steammachine","game":"7zip","ladder":"plans/x.yaml"}=` + "\r\n")
	req := httptest.NewRequest(http.MethodPost, "/api/runs", body)
	req.Host = "attacker.rebind.example:7777"
	req.Header.Set("Content-Type", "text/plain;charset=UTF-8")
	req.Header.Set("Origin", "https://evil.example")

	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403 - a cross-origin form post must never reach a handler: %s", rec.Code, rec.Body.String())
	}
	if fl.called {
		t.Fatal("the launcher ran for a cross-origin form post; a page in the operator's browser just started a run on real hardware")
	}
	var body2 map[string]string
	decodeJSON(t, rec, &body2)
	if strings.ContainsAny(body2["error"], `/\`) {
		t.Fatalf("refusal = %q contains a path separator; refusals must stay path-free", body2["error"])
	}
}

// Each of the three checks must stand on its own, because each closes
// something the others do not (see localCallerOnly). These cases isolate them:
// every request below is otherwise perfectly well-formed.
func TestGateRefusesEachHostileShapeIndependently(t *testing.T) {
	cases := []struct {
		name   string
		method string
		target string
		mutate func(*http.Request)
	}{
		{
			// DNS rebinding: the attacker's own name resolves to 127.0.0.1, so
			// the browser treats their page as same-origin and CAN read the
			// response - but the Host header still names them.
			"rebound host on a GET that discloses the device registry",
			http.MethodGet, "/api/devices",
			func(r *http.Request) { r.Host = "attacker.rebind.example:7777" },
		},
		{
			"rebound host on the launch endpoint",
			http.MethodPost, "/api/runs",
			func(r *http.Request) { r.Host = "attacker.rebind.example:7777" },
		},
		{
			"cross-origin Origin, everything else correct",
			http.MethodPost, "/api/runs",
			func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") },
		},
		{
			// A sandboxed iframe or a file:// page sends the opaque origin.
			"opaque null Origin",
			http.MethodPost, "/api/runs",
			func(r *http.Request) { r.Header.Set("Origin", "null") },
		},
		{
			"cross-origin Origin on a GET",
			http.MethodGet, "/api/runs",
			func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") },
		},
		{
			"POST with the form-friendly text/plain Content-Type",
			http.MethodPost, "/api/runs",
			func(r *http.Request) { r.Header.Set("Content-Type", "text/plain;charset=UTF-8") },
		},
		{
			"POST with a urlencoded form body",
			http.MethodPost, "/api/runs",
			func(r *http.Request) { r.Header.Set("Content-Type", "application/x-www-form-urlencoded") },
		},
		{
			"POST with a multipart form body",
			http.MethodPost, "/api/runs",
			func(r *http.Request) { r.Header.Set("Content-Type", "multipart/form-data; boundary=x") },
		},
		{
			"POST with no Content-Type at all - /api/doctor needs no body",
			http.MethodPost, "/api/doctor",
			func(r *http.Request) { r.Header.Del("Content-Type") },
		},
		{
			"POST with a lookalike media type",
			http.MethodPost, "/api/doctor",
			func(r *http.Request) { r.Header.Set("Content-Type", "application/json-but-not-really") },
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fl := &fakeLauncher{}
			srv := New(Config{Launcher: fl, Status: &fakeStatus{}, DevicesPath: "/nonexistent/devices.json"})
			req := localRequest(tc.method, tc.target,
				strings.NewReader(`{"device":"steammachine","game":"7zip","ladder":"plans/x.yaml"}`))
			tc.mutate(req)
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, req)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("status = %d, want 403: %s", rec.Code, rec.Body.String())
			}
			if fl.called {
				t.Fatal("the launcher ran despite a refused request")
			}
		})
	}
}

// The gate must not break the only client that exists today. An ordinary curl
// - no Origin header, Host 127.0.0.1:7777, and Content-Type: application/json
// on POSTs - must still reach every endpoint. "Not 403" is the assertion; the
// status beyond that belongs to each endpoint's own tests (an empty Config
// legitimately answers 500/503 on several of them).
func TestOrdinaryLocalClientStillReachesEveryEndpoint(t *testing.T) {
	srv := New(Config{
		Launcher:    &fakeLauncher{},
		Status:      &fakeStatus{status: gamerun.Status{RunID: "run-1", Phase: "done", Terminal: true, OK: true}},
		StorePath:   seedStore(t),
		PlanDir:     seedPlanDir(t, []string{"alien-isolation"}, 5),
		DevicesPath: filepath.Join(t.TempDir(), "devices.json"),
		RecipeDir:   t.TempDir(),
		RouteDir:    t.TempDir(),
	})
	cases := []struct {
		method, target string
	}{
		{http.MethodGet, "/api/devices"},
		{http.MethodGet, "/api/games"},
		{http.MethodGet, "/api/plans"},
		{http.MethodGet, "/api/routes"},
		{http.MethodGet, "/api/runs"},
		{http.MethodGet, "/api/runs/run-1"},
		{http.MethodGet, "/api/runs/run-1/events"},
		{http.MethodGet, "/api/score?device=devA&platform=platA&baseline=devA&baseline_platform=platA"},
		{http.MethodPost, "/api/runs"},
		{http.MethodPost, "/api/doctor"},
	}
	for _, tc := range cases {
		t.Run(tc.method+" "+tc.target, func(t *testing.T) {
			req := localRequest(tc.method, tc.target,
				strings.NewReader(`{"device":"steammachine","game":"alien-isolation","ladder":"plans/x.yaml"}`))
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, req)
			if rec.Code == http.StatusForbidden {
				t.Fatalf("an ordinary local client was refused: %s", rec.Body.String())
			}
		})
	}
}

// A loopback Origin is what a real local frontend served from this same server
// would send; refusing it would make the console impossible to build.
func TestLoopbackOriginIsAccepted(t *testing.T) {
	for _, origin := range []string{"http://127.0.0.1:7777", "http://localhost:7777", "http://[::1]:7777"} {
		fl := &fakeLauncher{result: LaunchResult{RunID: "alien-isolation-1"}}
		srv := New(Config{Launcher: fl})
		req := localRequest(http.MethodPost, "/api/runs",
			strings.NewReader(`{"device":"steammachine","game":"alien-isolation","ladder":"plans/x.yaml"}`))
		req.Header.Set("Origin", origin)
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusAccepted {
			t.Fatalf("origin %q: status = %d, want 202 - a page served by this server must be able to call it: %s",
				origin, rec.Code, rec.Body.String())
		}
	}
}

func TestIsLoopbackHostPort(t *testing.T) {
	for _, tc := range []struct {
		in   string
		want bool
	}{
		{"127.0.0.1:7777", true},
		{"127.0.0.1", true},
		{"localhost:7777", true},
		{"LOCALHOST", true},
		{"[::1]:7777", true},
		{"[::1]", true},
		{"::1", true},
		{"127.0.0.2:7777", true}, // still this machine's loopback interface
		{"", false},
		{"attacker.rebind.example:7777", false},
		{"192.0.2.10:7777", false},
		{"example.com", false},
		// A hostname that merely CONTAINS a loopback literal is not loopback.
		{"127.0.0.1.evil.example:7777", false},
		{"localhost.evil.example", false},
	} {
		if got := isLoopbackHostPort(tc.in); got != tc.want {
			t.Errorf("isLoopbackHostPort(%q) = %v, want %v", tc.in, got, tc.want)
		}
	}
}

func TestIsLoopbackOrigin(t *testing.T) {
	for _, tc := range []struct {
		in   string
		want bool
	}{
		{"http://127.0.0.1:7777", true},
		{"http://localhost:7777", true},
		{"https://127.0.0.1", true},
		{"http://[::1]:7777", true},
		{"null", false},
		{"", false},
		{"https://evil.example", false},
		{"http://127.0.0.1.evil.example", false},
		// A non-http scheme is refused outright rather than having its host
		// component trusted.
		{"file://", false},
		{"chrome-extension://abcdef", false},
	} {
		if got := isLoopbackOrigin(tc.in); got != tc.want {
			t.Errorf("isLoopbackOrigin(%q) = %v, want %v", tc.in, got, tc.want)
		}
	}
}

func TestIsJSONContentType(t *testing.T) {
	for _, tc := range []struct {
		in   string
		want bool
	}{
		{"application/json", true},
		{"application/json; charset=utf-8", true},
		{"Application/JSON", true},
		{"", false},
		{"text/plain;charset=UTF-8", false},
		{"application/x-www-form-urlencoded", false},
		{"multipart/form-data; boundary=x", false},
		{"application/json-but-not-really", false},
	} {
		if got := isJSONContentType(tc.in); got != tc.want {
			t.Errorf("isJSONContentType(%q) = %v, want %v", tc.in, got, tc.want)
		}
	}
}

func decodeJSON(t *testing.T, rec *httptest.ResponseRecorder, into any) {
	t.Helper()
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("Content-Type = %q, want application/json", ct)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), into); err != nil {
		t.Fatalf("response is not valid JSON (%v): %s", err, rec.Body.String())
	}
}
