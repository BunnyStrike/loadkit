package uiserver

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The SPA must be served from the same origin as the API. That is not
// cosmetic: localCallerOnly requires a loopback Origin, and a page served
// from any other origin would be refused by the very gate that protects the
// API - so a separately-hosted frontend could not talk to it at all.
func TestRootServesTheSPA(t *testing.T) {
	srv := New(Config{})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET / = %d, want 200", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "<div id=\"root\"") {
		t.Fatalf("GET / did not serve an SPA shell: %s", rec.Body.String())
	}
}

// A deep link must serve the shell too, or refreshing on /runs 404s.
func TestUnknownNonAPIPathServesTheSPAShell(t *testing.T) {
	srv := New(Config{})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/runs/abc", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("deep link = %d, want 200 (client-side routing)", rec.Code)
	}
}

// An unknown /api/ path must still 404 as JSON - it must NOT fall through to
// the SPA shell, or a client would parse HTML as an API response.
func TestUnknownAPIPathStill404s(t *testing.T) {
	srv := New(Config{})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/nope", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("GET /api/nope = %d, want 404 - API paths must never serve the SPA shell", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "<div id=\"root\"") {
		t.Fatal("an unknown API path served the SPA shell; a client would parse HTML as JSON")
	}
}
