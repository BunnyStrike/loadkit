package soak

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/bunnystrike/rigbench/internal/sensors"
)

func fixtureSources(t *testing.T) []sensors.Source {
	t.Helper()
	root := fstest.MapFS{
		"sys/class/hwmon/hwmon1/name":                    &fstest.MapFile{Data: []byte("steamdeck_hwmon\n")},
		"sys/class/hwmon/hwmon1/fan1_input":              &fstest.MapFile{Data: []byte("2310\n")},
		"sys/class/hwmon/hwmon3/name":                    &fstest.MapFile{Data: []byte("k10temp\n")},
		"sys/class/hwmon/hwmon3/temp1_input":             &fstest.MapFile{Data: []byte("72375\n")},
		"sys/class/hwmon/hwmon5/name":                    &fstest.MapFile{Data: []byte("amdgpu\n")},
		"sys/class/hwmon/hwmon5/power1_average":          &fstest.MapFile{Data: []byte("84000000\n")},
		"sys/class/hwmon/hwmon5/temp1_input":             &fstest.MapFile{Data: []byte("66000\n")},
		"sys/class/hwmon/hwmon5/freq1_input":             &fstest.MapFile{Data: []byte("0\n")}, // idle: a REAL 0
		"sys/class/hwmon/hwmon5/device/gpu_busy_percent": &fstest.MapFile{Data: []byte("0\n")},
	}
	gpu, err := sensors.NewHwmon(root)
	if err != nil {
		t.Fatal(err)
	}
	cpu, _ := sensors.NewCPUTemp(root)
	fans, _ := sensors.NewFans(root)
	return []sensors.Source{gpu, cpu, fans}
}

type stubNoise struct{ v float64 }

func (s stubNoise) Read() (float64, bool) { return s.v, true }

func TestRunWritesContinuousTimelineWithMarksAndNoise(t *testing.T) {
	dir := t.TempDir()
	out := filepath.Join(dir, "soak.csv")
	marks := filepath.Join(dir, "soak.marks")

	// A mark written BEFORE the loop starts (its timestamp is in the past)
	// must land on the very first row.
	if err := AppendMark(marks, time.Now().Add(-time.Second), "fan audible from couch"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	rowsSeen := 0
	go func() {
		// Add a live mark mid-run, then stop after a few ticks.
		time.Sleep(60 * time.Millisecond)
		_ = AppendMark(marks, time.Now(), "opened the window")
		time.Sleep(80 * time.Millisecond)
		cancel()
	}()
	n, err := Run(ctx, Options{
		Out: out, Interval: 20 * time.Millisecond, Sources: fixtureSources(t), Noise: stubNoise{38.5}, Marks: marks,
		OnRow: func(Row) { rowsSeen++ },
	})
	if err != nil {
		t.Fatal(err)
	}
	if n < 4 || rowsSeen != n {
		t.Fatalf("rows = %d (callback saw %d), want several", n, rowsSeen)
	}

	f, _ := os.Open(out)
	header, rows, err := ReadTimeline(f)
	f.Close()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(header, ",") != strings.Join(Header, ",") {
		t.Fatalf("header = %v", header)
	}
	if len(rows) != n {
		t.Fatalf("file has %d rows, loop reported %d", len(rows), n)
	}
	first := rows[0]
	col := func(name string) int {
		for i, h := range header {
			if h == name {
				return i
			}
		}
		t.Fatalf("no column %s", name)
		return -1
	}
	if first[col("event")] != "fan audible from couch" {
		t.Fatalf("pre-existing mark should be on row 0: %q", first[col("event")])
	}
	if first[col("gpu_power_w")] != "84.00" || first[col("cpu_temp_c")] != "72.38" || first[col("fan_rpm")] != "2310" {
		t.Fatalf("row 0 = %v", first)
	}
	if first[col("gpu_clock_mhz")] != "0.0" {
		t.Fatalf("an idle 0 MHz clock is a REAL reading and must be written, got %q", first[col("gpu_clock_mhz")])
	}
	if first[col("wall_power_w")] != "" {
		t.Fatalf("no wall meter: cell must be empty, got %q", first[col("wall_power_w")])
	}
	if first[col("noise_dba")] != "38.5" {
		t.Fatalf("noise = %q", first[col("noise_dba")])
	}
	found := false
	for _, r := range rows[1:] {
		if r[col("event")] == "opened the window" {
			found = true
		}
	}
	if !found {
		t.Fatal("the live mark never reached the timeline")
	}
	// Monotonic wall clock + elapsed.
	prev, _ := ParseAt(rows[0][0])
	for _, r := range rows[1:] {
		at, err := ParseAt(r[0])
		if err != nil || at.Before(prev) {
			t.Fatalf("at column not monotonic/parseable: %v %v", r[0], err)
		}
		prev = at
	}
}

func TestAnnotateAfterTheFact(t *testing.T) {
	dir := t.TempDir()
	out := filepath.Join(dir, "soak.csv")
	w, err := Create(out)
	if err != nil {
		t.Fatal(err)
	}
	base := time.Date(2026, 9, 5, 20, 0, 0, 0, time.UTC)
	for i := 0; i < 5; i++ {
		s := sensors.Sample{GPUTempC: 60 + float64(i)}
		if err := w.WriteRow(Row{At: base.Add(time.Duration(i) * time.Second), Elapsed: time.Duration(i) * time.Second, Sample: s}); err != nil {
			t.Fatal(err)
		}
	}
	w.Close()

	idx, err := Annotate(out, base.Add(2500*time.Millisecond), "fan audible")
	if err != nil {
		t.Fatal(err)
	}
	if idx != 3 {
		t.Fatalf("annotated row %d, want 3 (first row at/after 20:00:02.5)", idx)
	}
	// A second annotation on the same instant joins, never overwrites.
	if _, err := Annotate(out, base.Add(3*time.Second), "clocks dropped"); err != nil {
		t.Fatal(err)
	}
	// Past the end lands on the last row.
	last, err := Annotate(out, base.Add(time.Hour), "session end")
	if err != nil || last != 4 {
		t.Fatalf("late annotation row %d err %v, want 4", last, err)
	}
	f, _ := os.Open(out)
	_, rows, _ := ReadTimeline(f)
	f.Close()
	if rows[3][len(Header)-1] != "fan audible | clocks dropped" {
		t.Fatalf("event cell = %q", rows[3][len(Header)-1])
	}
	if rows[4][len(Header)-1] != "session end" {
		t.Fatalf("last row event = %q", rows[4][len(Header)-1])
	}
	if rows[2][len(Header)-1] != "" {
		t.Fatal("unannotated rows must keep an empty event")
	}
}

func TestRunRefusesWithNothingToLog(t *testing.T) {
	if _, err := Run(context.Background(), Options{Out: filepath.Join(t.TempDir(), "x.csv")}); err == nil {
		t.Fatal("no sources and no noise probe must be refused, not produce an empty-column file")
	}
}

func TestCommandNoiseParsesFirstNumber(t *testing.T) {
	v, ok := CommandNoise{Command: "echo 'level: 41.7 dBA'"}.Read()
	if !ok || v != 41.7 {
		t.Fatalf("got %v %v", v, ok)
	}
	if _, ok := (CommandNoise{Command: "false"}).Read(); ok {
		t.Fatal("a failing command must yield no reading")
	}
}
