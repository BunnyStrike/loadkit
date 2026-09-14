package uiserver

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/bunnystrike/rigbench/internal/gamerun"
)

// StatusSource reads a run's status file. On a real deployment this reads it
// over SSH from the device; in tests it is a fake.
//
// CRITICAL for any implementation: the status file is written temp+rename, so
// rename REPLACES THE INODE. `tail -f` follows the old, deleted file and
// silently sees nothing forever. Implementations must POLL and re-read the
// whole file. Because the contract's events[] array is cumulative, a poll that
// misses a beat loses no history.
//
// CONTRACT FOR IMPLEMENTERS (same rule as Launcher in launch.go, and for the
// same reason - read it before wiring up the SSH driver): handleRunEvents
// below does NOT forward Read's error text to the client verbatim, precisely
// because Task 2 already leaked an absolute filesystem path into an HTTP
// response once, on this same unauthenticated-loopback server, and that
// mistake must not recur. That said, do not rely on the handler as your only
// line of defense - it can only see the error message as one opaque string,
// so it cannot redact secrets embedded inside it. An implementation of Read
// (Task 5's SSH driver in particular) MUST NOT return an error whose message
// contains: raw stderr/stdout captured from the remote command, an absolute
// filesystem path (local or remote), or any other string not deliberately
// composed FOR an operator to read. Sanitize/rewrap at the point the exec or
// SSH error is produced, inside the implementation.
//
// SECOND OBLIGATION - ctx is not decoration either. Every Read is remote work
// ON THE DEVICE UNDER TEST (the real driver runs `cat` over SSH there), and
// the ctx handed in is the HTTP request's: it is cancelled the moment the
// client navigates away or closes its EventSource. An implementation MUST pass
// it down to whatever it blocks on - exec.CommandContext, not exec.Command -
// so that a disconnected client stops costing the measured machine work.
// Before this parameter existed, handleRunEvents' select on r.Context().Done()
// could only fire BETWEEN polls, so an in-flight ssh kept running (and kept a
// process alive on the device) after the client was gone. An implementation
// that ignores ctx re-opens that hole; there is nothing the handler can do
// about it from out here.
type StatusSource interface {
	Read(ctx context.Context, runID string) (gamerun.Status, error)
}

// statusPollInterval is how often the stream re-reads the status file. The
// observer is on the CONTROLLER, not the device under test, so this does not
// perturb the measurement the way an on-device GUI would - but it is not free
// either, so it stays slow relative to a run's transitions (seconds apart).
//
// A var, not a const: events_test.go shortens it to exercise the mid-stream
// poll path (a second Read, after the first succeeds) without a real test
// waiting out a 2-second ticker. Production callers never touch this.
var statusPollInterval = 2 * time.Second

func (s *Server) handleRunEvents(w http.ResponseWriter, r *http.Request) {
	if s.cfg.Status == nil {
		writeError(w, http.StatusServiceUnavailable,
			"this server has no status source configured; it cannot follow live runs")
		return
	}
	runID := r.PathValue("id")

	// Read once before switching to SSE framing, so a missing run can still be
	// answered with a normal JSON error instead of a half-open stream.
	first, err := s.cfg.Status.Read(r.Context(), runID)
	if err != nil {
		// Do NOT put err.Error() in the response. This endpoint is reachable,
		// unauthenticated, from any page open in the operator's browser (see
		// server.go's listenAddr comment), and a StatusSource's error can
		// legitimately embed exec output or an absolute path on the device -
		// Task 5 wraps real SSH/exec failures here, and the StatusSource
		// contract above only asks implementers not to produce that; it does
		// not guarantee they never will. Task 2 already made exactly this
		// mistake once, for a filesystem path in a plan-load error. Log the
		// detail server-side and tell the operator only what they need: which
		// run, and that its status is unavailable - not why in the remote
		// system's own words.
		//
		// runID is logged with %q, not %s: it is attacker-controlled (see the
		// comment on sendComment's call site below for why) and %q escapes
		// control characters instead of writing them to the log verbatim, so a
		// crafted run id cannot inject fake log lines or terminal escapes into
		// whatever is tailing this process's output.
		fmt.Printf("uiserver: reading status for run %q: %v\n", runID, err)
		// runID also lands in the JSON response body below, but that sink is
		// safe: writeError -> writeJSON -> json.Encode escapes control
		// characters as \uXXXX inside the JSON string. That is NOT true of the
		// raw SSE writer sendComment uses further down, which is why runID is
		// dropped from that message entirely rather than escaped.
		writeError(w, http.StatusNotFound,
			"no readable status for run "+runID+"; it may not exist, or its status file is unavailable")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)

	flusher, _ := w.(http.Flusher)
	sendStatus(w, flusher, first)
	if first.Terminal {
		return
	}

	ticker := time.NewTicker(statusPollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-r.Context().Done():
			return // client navigated away
		case <-ticker.C:
			st, err := s.cfg.Status.Read(r.Context(), runID)
			if err != nil {
				// The file went away mid-run. Report it and stop; NEVER infer a
				// result - "process gone + non-terminal" is the abandoned case,
				// and the client decides what that means. As above, the raw
				// error stays server-side only (and %q for the same reason as
				// the initial-read log line above).
				fmt.Printf("uiserver: reading status for run %q: %v\n", runID, err)
				// runID is deliberately NOT included in this message, unlike the
				// 404 path above. sendComment below writes straight to the raw
				// SSE wire via fmt.Fprintf with no escaping, and Go's ServeMux
				// matches {id} against the ALREADY PERCENT-DECODED request path
				// - so a runID containing a literal CR/LF (from a URL-encoded
				// %0D%0A) would be written to the stream as real line breaks.
				// Concatenated in, that lets a hostile page terminate this
				// comment early and forge a SUBSEQUENT "data: {...}" frame of
				// its own choosing, indistinguishable from a real sendStatus
				// frame to any EventSource client - e.g. a fabricated
				// {"terminal":true,"ok":true}, exactly the false-success this
				// project's "fail toward no number" rule exists to prevent. The
				// client already knows which run it asked for (it opened this
				// connection), so identifying the run here adds nothing worth
				// that risk - the fix is to not carry attacker input into this
				// sink at all, not to escape it.
				sendComment(w, flusher, "status became unreadable; treating run as abandoned")
				return
			}
			sendStatus(w, flusher, st)
			if st.Terminal {
				return
			}
		}
	}
}

// sendStatus writes one SSE frame carrying the WHOLE status snapshot, not a
// delta. The contract's events[] is already cumulative, so a client that
// reconnects or misses a frame recovers everything from the next one.
func sendStatus(w http.ResponseWriter, f http.Flusher, st gamerun.Status) {
	raw, err := json.Marshal(st)
	if err != nil {
		// gamerun.Status is a plain struct of strings/bools/a slice - this is
		// practically unreachable - but every other error path in this file
		// logs server-side before giving up, and a silently dropped frame
		// (the client just sees the stream go quiet until the next poll)
		// deserves the same visibility as the others.
		fmt.Printf("uiserver: marshaling status for run %q: %v\n", st.RunID, err)
		return
	}
	fmt.Fprintf(w, "data: %s\n\n", raw)
	if f != nil {
		f.Flush()
	}
}

func sendComment(w http.ResponseWriter, f http.Flusher, msg string) {
	fmt.Fprintf(w, ": %s\n\n", msg)
	if f != nil {
		f.Flush()
	}
}
