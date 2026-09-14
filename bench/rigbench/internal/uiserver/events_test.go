package uiserver

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bunnystrike/rigbench/internal/gamerun"
)

type fakeStatus struct {
	status gamerun.Status
	err    error
	reads  int
}

func (f *fakeStatus) Read(_ context.Context, runID string) (gamerun.Status, error) {
	f.reads++
	return f.status, f.err
}

func TestEventsStreamsSSEAndStopsAtTerminal(t *testing.T) {
	fs := &fakeStatus{status: gamerun.Status{
		RunID: "r1", Phase: "done", Terminal: true, OK: true,
		Events: []gamerun.Event{
			{At: "2026-08-03T19:32:33Z", Kind: "started", Detail: "alien-isolation"},
			{At: "2026-08-03T19:34:57Z", Kind: "bundle_sealed", Detail: "7ee2006b"},
		},
	}}
	srv := New(Config{Status: fs})

	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/runs/r1/events", nil))

	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		t.Fatalf("Content-Type = %q, want text/event-stream", ct)
	}
	body := rec.Body.String()
	if !strings.Contains(body, "bundle_sealed") {
		t.Fatalf("stream did not carry the events: %s", body)
	}
	if !strings.Contains(body, "data: ") {
		t.Fatalf("stream is not SSE-framed: %s", body)
	}
	// A terminal status must end the stream; otherwise a browser holds an
	// open connection to a run that finished.
	if fs.reads > 2 {
		t.Fatalf("read the status %d times after it was already terminal; the stream must stop", fs.reads)
	}
}

func TestEventsWithoutAStatusSourceIsUnavailable(t *testing.T) {
	srv := New(Config{})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/runs/r1/events", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503 when no status source is configured", rec.Code)
	}
}

// A run whose status file has vanished is not a server error - it is the
// "abandoned" case the status contract defines. Report it, never infer success.
func TestEventsMissingStatusIsReportedNotInvented(t *testing.T) {
	srv := New(Config{Status: &fakeStatus{err: errors.New("no such file")}})
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/runs/r1/events", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404 for a run with no readable status file", rec.Code)
	}
}

// sequenceStatus answers the first Read with a non-terminal status (so the
// handler enters the poll loop) and every Read after that with an error (so
// the handler takes the mid-stream "status became unreadable" path).
type sequenceStatus struct {
	first     gamerun.Status
	errAfter  error
	usedFirst bool
}

func (s *sequenceStatus) Read(_ context.Context, runID string) (gamerun.Status, error) {
	if !s.usedFirst {
		s.usedFirst = true
		return s.first, nil
	}
	return gamerun.Status{}, s.errAfter
}

// Regression test for the fix-round-1 finding: handleRunEvents used to build
// its mid-stream "status unreadable" SSE comment by concatenating the
// request's runID straight into the message, e.g.
// "status unreadable for run "+runID+"; treating as abandoned", then wrote it
// to the wire with fmt.Fprintf and NO escaping. Go's ServeMux matches {id}
// against the already percent-decoded path, so a URL containing %0D%0A in the
// run id segment puts a literal CR/LF into r.PathValue("id") and, before the
// fix, straight into the raw SSE stream. That let a crafted URL terminate the
// legitimate ": ..." comment early and forge a SUBSEQUENT "data: {...}" frame
// of the attacker's choosing (e.g. {"terminal":true,"ok":true}) - a spoofed
// success for a run that actually went unreadable, exactly the "fail toward
// a number" outcome this project's status contract forbids.
//
// This test calls handleRunEvents directly with req.SetPathValue, rather than
// routing a raw URL through Handler()'s mux, because the vulnerable sink is
// entirely inside the handler (what it does with runID once extracted) - the
// mux's own decoding behavior is not what changed, and is exercised already
// by every other test in this file that goes through srv.Handler().
func TestEventsMidStreamUnreadableDoesNotInjectSSEFrame(t *testing.T) {
	orig := statusPollInterval
	statusPollInterval = 5 * time.Millisecond
	t.Cleanup(func() { statusPollInterval = orig })

	fs := &sequenceStatus{
		first:    gamerun.Status{RunID: "r1", Phase: "running"}, // Terminal: false -> enters poll loop
		errAfter: errors.New("no such file"),
	}
	srv := New(Config{Status: fs})

	maliciousRunID := "r1\r\ndata: {\"run_id\":\"r1\",\"terminal\":true,\"ok\":true}\r\n\r\n; forged"

	req := localRequest(http.MethodGet, "/api/runs/placeholder/events", nil)
	req.SetPathValue("id", maliciousRunID)
	rec := httptest.NewRecorder()

	srv.handleRunEvents(rec, req)

	body := rec.Body.String()
	if !strings.Contains(body, `"run_id":"r1"`) {
		t.Fatalf("stream is missing the legitimate first snapshot: %q", body)
	}
	// The only two things this stream ever writes are sendStatus frames
	// ("data: ...") and, at most, one sendComment (": ..."). Exactly one
	// legitimate "data: " frame (the first snapshot) is expected; a second
	// one appearing means the mid-stream comment leaked attacker-controlled
	// bytes that formed a forged frame.
	if n := strings.Count(body, "data: "); n != 1 {
		t.Fatalf("want exactly 1 SSE data frame (the legitimate first snapshot), got %d: %q", n, body)
	}
	if strings.Contains(body, "forged") {
		t.Fatalf("attacker-controlled runID content leaked into the SSE stream: %q", body)
	}
}

// ctxCapturingStatus records the context each Read is handed, so a test can
// prove the handler passed the REQUEST's context down rather than inventing a
// background one.
type ctxCapturingStatus struct {
	status gamerun.Status
	got    context.Context
}

func (c *ctxCapturingStatus) Read(ctx context.Context, _ string) (gamerun.Status, error) {
	c.got = ctx
	return c.status, nil
}

// Every Read is remote work ON THE DEVICE UNDER TEST - the real driver runs
// `cat` there over SSH. The handler's select on r.Context().Done() can only
// fire BETWEEN polls, so before Read took a context, a client that navigated
// away left an in-flight ssh (and a process on the measured machine) running to
// completion with nobody watching. This pins the plumbing: the context Read
// receives must be the request's, i.e. it must be cancelled when the request is.
func TestEventsPassesTheRequestContextToTheStatusSource(t *testing.T) {
	fs := &ctxCapturingStatus{status: gamerun.Status{RunID: "r1", Phase: "done", Terminal: true, OK: true}}
	srv := New(Config{Status: fs})

	ctx, cancel := context.WithCancel(context.Background())
	req := localRequest(http.MethodGet, "/api/runs/r1/events", nil).WithContext(ctx)
	srv.Handler().ServeHTTP(httptest.NewRecorder(), req)

	if fs.got == nil {
		t.Fatal("the status source was handed a nil context")
	}
	if fs.got.Err() != nil {
		t.Fatalf("the context was already cancelled during the read: %v", fs.got.Err())
	}
	cancel()
	if fs.got.Err() == nil {
		t.Fatal("cancelling the request did not cancel the context handed to Read; a disconnected client would keep an ssh alive against the device under test")
	}
}
