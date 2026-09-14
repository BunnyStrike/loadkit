package gamerun

import (
	"bytes"
	"strings"
	"testing"
	"time"
)

// A minimal but realistic MangoHud CSV: two preamble lines, a header row whose
// last column is "elapsed", then per-frame rows whose elapsed is ns since log
// start. Frametimes are irrelevant to slicing; only the elapsed column gates.
const sampleCSV = `os,cpu,gpu,ram,kernel,driver,cpuscheduler
Arch,Ryzen,RDNA,16GB,6.1,mesa,none
fps,frametime,cpu_load,gpu_load,cpu_temp,gpu_temp,elapsed
60,16.6,10,80,50,60,1000000000
61,16.4,10,81,50,60,2000000000
59,16.9,10,82,50,60,3000000000
60,16.6,10,83,50,60,4000000000
58,17.2,10,84,50,60,5000000000
`

func TestSliceMangoHudWindowKeepsPreambleAndInRangeRows(t *testing.T) {
	var out bytes.Buffer
	// keep [2s, 4s] inclusive -> rows at 2e9, 3e9, 4e9 ns (3 frames).
	frames, err := SliceMangoHudWindow(strings.NewReader(sampleCSV), &out, 2_000_000_000, 4_000_000_000)
	if err != nil {
		t.Fatal(err)
	}
	if frames != 3 {
		t.Errorf("frames = %d, want 3", frames)
	}
	got := out.String()
	// The 3-line header block (2 preamble + column header) must survive verbatim
	// so `import --format mangohud` reads the sliced file exactly like a raw one.
	for _, must := range []string{"os,cpu,gpu", "Arch,Ryzen", "fps,frametime"} {
		if !strings.Contains(got, must) {
			t.Errorf("sliced output missing header line %q\n%s", must, got)
		}
	}
	if strings.Contains(got, "1000000000") {
		t.Error("row at 1s should be trimmed (before window)")
	}
	if strings.Contains(got, "5000000000") {
		t.Error("row at 5s should be trimmed (after window)")
	}
	for _, keep := range []string{"2000000000", "3000000000", "4000000000"} {
		if !strings.Contains(got, keep) {
			t.Errorf("row at %s should be kept", keep)
		}
	}
}

func TestSliceMangoHudWindowEmptyWindowKeepsNoFrames(t *testing.T) {
	var out bytes.Buffer
	frames, err := SliceMangoHudWindow(strings.NewReader(sampleCSV), &out, 100_000_000_000, 200_000_000_000)
	if err != nil {
		t.Fatal(err)
	}
	if frames != 0 {
		t.Errorf("frames = %d, want 0 (window past all data)", frames)
	}
	// Header still emitted (a zero-frame slice is a valid, if useless, file).
	if !strings.Contains(out.String(), "fps,frametime") {
		t.Error("header must survive even a zero-frame slice")
	}
}

// A file with no recognizable header must fail LOUDLY, never silently emit a
// slice that drops the whole measurement.
func TestSliceMangoHudWindowNoHeaderErrors(t *testing.T) {
	var out bytes.Buffer
	_, err := SliceMangoHudWindow(strings.NewReader("just,some,noise\n1,2,3\n"), &out, 0, 1)
	if err == nil {
		t.Fatal("want error when no frametime header row is present")
	}
}

// The elapsed column is found BY NAME, not by fixed offset (the standing rule) —
// so a layout with elapsed not-last still slices correctly.
func TestSliceMangoHudWindowElapsedNotLastColumn(t *testing.T) {
	csv := `sys,info
a,b
frametime,elapsed,fps
16.6,1000000000,60
16.4,3000000000,61
16.9,9000000000,59
`
	var out bytes.Buffer
	frames, err := SliceMangoHudWindow(strings.NewReader(csv), &out, 2_000_000_000, 5_000_000_000)
	if err != nil {
		t.Fatal(err)
	}
	if frames != 1 {
		t.Errorf("frames = %d, want 1 (only elapsed=3e9 is in [2e9,5e9])", frames)
	}
	if !strings.Contains(out.String(), "16.4,3000000000") {
		t.Error("the in-window row should be kept")
	}
}

func TestParseMangoHudLogStart(t *testing.T) {
	ts, ok := ParseMangoHudLogStart("Spider-Man_2026-07-26_14-30-05.csv")
	if !ok {
		t.Fatal("should parse a standard MangoHud log filename")
	}
	want := time.Date(2026, 7, 26, 14, 30, 5, 0, time.Local)
	if !ts.Equal(want) {
		t.Errorf("parsed %v, want %v", ts, want)
	}
	if _, ok := ParseMangoHudLogStart("no-timestamp-here.csv"); ok {
		t.Error("a filename without a timestamp must not parse")
	}
}

// The window math: capture wall-clock [capStart,capEnd] against a known logStart,
// trimmed at both edges, becomes an elapsed-ns range relative to log start.
func TestWindowNanos(t *testing.T) {
	logStart := time.Date(2026, 7, 26, 14, 0, 0, 0, time.Local)
	capStart := logStart.Add(10 * time.Second)
	capEnd := logStart.Add(70 * time.Second)
	s, e := windowNanos(logStart, capStart, capEnd, 2*time.Second)
	// start = (10 + 2)s, end = (70 - 2)s
	if s != 12_000_000_000 {
		t.Errorf("startNs = %d, want 12e9", s)
	}
	if e != 68_000_000_000 {
		t.Errorf("endNs = %d, want 68e9", e)
	}
}

func TestWindowNanosClampsNegativeStart(t *testing.T) {
	logStart := time.Date(2026, 7, 26, 14, 0, 0, 0, time.Local)
	// capture began BEFORE the log did (edge case): start must clamp to 0.
	capStart := logStart.Add(-5 * time.Second)
	capEnd := logStart.Add(60 * time.Second)
	s, _ := windowNanos(logStart, capStart, capEnd, 2*time.Second)
	if s != 0 {
		t.Errorf("startNs = %d, want 0 (clamped)", s)
	}
}
