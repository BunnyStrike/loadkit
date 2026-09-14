package main

import (
	"strings"
	"testing"
	"time"

	"github.com/bunnystrike/rigbench/internal/gamerun"
	"github.com/bunnystrike/rigbench/internal/suite"
)

// TestPassFailureDetailClassifiesLikeTheCell is the regression test for the
// first demo run: a cell refused before any pass started ("no platform
// section for darwin") produced three per-pass records tagged "unknown"
// while the cell itself said not_runnable_here.
func TestPassFailureDetailClassifiesLikeTheCell(t *testing.T) {
	cellErr := "alien-isolation has no platform section for darwin - not runnable here"
	for pass := 1; pass <= 3; pass++ {
		d := passFailureDetail(cellErr, pass, false)
		if d != cellErr {
			t.Fatalf("pass %d detail = %q, want the cell error verbatim", pass, d)
		}
		if got := suite.ClassifyFailure(d); got != suite.ReasonNotRunnableHere {
			t.Fatalf("pass %d classified %s, want not_runnable_here", pass, got)
		}
	}
}

func TestPassFailureDetailNamedPassWinsAndLaterPassesAreNeverStarted(t *testing.T) {
	cellErr := "rung 0 pass 1 result: no benchmark result in /x within 4m0s; rung 0 pass 2 launch: exit status 1"
	if d := passFailureDetail(cellErr, 1, true); !strings.HasPrefix(d, "rung 0 pass 1 result") {
		t.Fatalf("pass 1 detail = %q", d)
	}
	if d := passFailureDetail(cellErr, 2, true); suite.ClassifyFailure(d) != suite.ReasonLaunchFailed {
		t.Fatalf("pass 2 detail = %q", d)
	}
	d3 := passFailureDetail(cellErr, 3, true)
	if !strings.HasPrefix(d3, "pass never started") || !strings.Contains(d3, cellErr) {
		t.Fatalf("pass 3 detail = %q", d3)
	}
	if d := passFailureDetail("", 2, false); d == "" {
		t.Fatal("an empty cell error must still yield a stated detail")
	}
}

func TestPassWindowsFromStatusEvents(t *testing.T) {
	st := gamerun.Status{Events: []gamerun.Event{
		{At: "2026-09-05T19:00:00Z", Kind: "started", Detail: "x"},
		{At: "2026-09-05T19:00:10Z", Kind: "pass_started", Detail: "rung 0 pass 1"},
		{At: "2026-09-05T19:02:00Z", Kind: "pass_imported", Detail: "run-a"},
		{At: "2026-09-05T19:02:05Z", Kind: "pass_started", Detail: "rung 0 pass 2"},
	}}
	cellStart := mustTime("2026-09-05T18:59:50Z")
	cellEnd := mustTime("2026-09-05T19:04:00Z")
	w := passWindows(st, cellStart, cellEnd)
	if len(w) != 2 {
		t.Fatalf("windows = %+v", w)
	}
	if !w[1].from.Equal(mustTime("2026-09-05T19:00:10Z")) || !w[1].to.Equal(mustTime("2026-09-05T19:02:05Z")) {
		t.Fatalf("pass 1 window = %+v", w[1])
	}
	if !w[2].to.Equal(cellEnd) {
		t.Fatalf("last pass must run to the cell end: %+v", w[2])
	}
	if passNumber("pass 7") != 7 || passNumber("no number") != 0 {
		t.Fatal("passNumber parsing")
	}
}

func TestOneRungLadderIsLoadable(t *testing.T) {
	y := oneRungLadder("alien-isolation", map[string]string{"resolution": "3840x2160"})
	if !strings.Contains(y, "game: alien-isolation") || !strings.Contains(y, "resolution: 3840x2160") {
		t.Fatalf("ladder yaml = %q", y)
	}
}

func mustTime(s string) time.Time {
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		panic(err)
	}
	return t
}
