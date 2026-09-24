package metrics

import (
	"math"
	"math/rand"
	"os"
	"testing"

	"github.com/bunnystrike/rigbench/internal/capture"
)

// loadFixture parses a real committed MangoHud log the same way rigbench
// itself does (capture.NewMangoHud().Parse), so these tests exercise
// detectFrameCap through the exact path metrics.Compute uses in production,
// not a hand-built trace.
func loadFixture(t *testing.T, path string) capture.Trace {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatalf("open %s: %v", path, err)
	}
	defer f.Close()
	tr, err := capture.NewMangoHud().Parse(f)
	if err != nil {
		t.Fatalf("parse %s: %v", path, err)
	}
	return tr
}

// TestRealFixturesClassifyCorrectly is the headline acceptance test from
// plan A2 (docs/superpowers/plans/2026-07-22-rigbench-p1.md): the three real
// captures with independently known ground truth (FINDINGS.md, "Game mode
// vs desktop mode") must each classify correctly. This is the exact
// distinction a hardcoded refresh-rate list cannot make: the desktop and
// game-mode captures are the SAME title on the SAME box, and only one of
// the two is actually governed by a cap.
func TestRealFixturesClassifyCorrectly(t *testing.T) {
	cases := []struct {
		name      string
		path      string
		wantCap   bool
		wantHzMin float64 // only checked when wantCap
		wantHzMax float64
	}{
		{
			name:      "game mode - CAPPED at 60Hz (FINDINGS.md: 88.6% of frames at ~16.67ms)",
			path:      "../../testdata/mangohud-game/steamos-navi33-control-dx12-gamemode-1.csv",
			wantCap:   true,
			wantHzMin: 59, wantHzMax: 61,
		},
		{
			name:    "desktop mode - NOT capped (FINDINGS.md: 41.7% of frames faster than 10ms)",
			path:    "../../testdata/mangohud-game/steamos-navi33-control-dx12-1.csv",
			wantCap: false,
		},
		{
			name:    "vkcube-1 - NOT capped (~144fps steady, GPU-bound jitter, not a compositor cap)",
			path:    "../../testdata/mangohud/steamos-navi33-vkcube-1.csv",
			wantCap: false,
		},
		{
			name:    "vkcube-2 - NOT capped",
			path:    "../../testdata/mangohud/steamos-navi33-vkcube-2.csv",
			wantCap: false,
		},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			tr := loadFixture(t, c.path)
			m := Compute(tr)

			if c.wantCap {
				if m.FrameCapHz == nil {
					t.Fatalf("FrameCapHz = nil, want a detected cap (%s)", c.name)
				}
				if *m.FrameCapHz < c.wantHzMin || *m.FrameCapHz > c.wantHzMax {
					t.Errorf("FrameCapHz = %v, want in [%v,%v]", *m.FrameCapHz, c.wantHzMin, c.wantHzMax)
				}
				if m.FrameCapFraction < 0.5 {
					t.Errorf("FrameCapFraction = %v, want a majority of frames (this fixture is 88.6%% per FINDINGS.md)", m.FrameCapFraction)
				}
			} else {
				if m.FrameCapHz != nil {
					t.Errorf("FrameCapHz = %v (fraction %.3f), want nil - %s", *m.FrameCapHz, m.FrameCapFraction, c.name)
				}
				if m.FrameCapFraction != 0 {
					t.Errorf("FrameCapFraction = %v, want 0 when not capped", m.FrameCapFraction)
				}
			}
		})
	}
}

// TestSteady60FPSWithNaturalScatterIsNotFlagged is the false-positive case
// that separates a real detector from a list-matcher (plan A2): a trace
// centered on 60fps with ordinary two-sided jitter - some frames faster,
// some slower, no floor - must NOT be reported as capped, even though its
// mean sits exactly on a "canonical" interval a naive matcher would flag.
func TestSteady60FPSWithNaturalScatterIsNotFlagged(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	tr := capture.Trace{Source: "test"}
	tm := 0.0
	for i := 0; i < 2000; i++ {
		// Gaussian jitter, sigma=1.5ms, symmetric about the 60fps interval -
		// materially both faster AND slower, unlike a cap's one-sided wall.
		ft := 16.6667 + rng.NormFloat64()*1.5
		if ft < 0.5 {
			ft = 0.5
		}
		tr.Frames = append(tr.Frames, capture.Frame{TimeMs: tm, FrametimeMs: ft})
		tm += ft
	}

	m := Compute(tr)
	if m.FrameCapHz != nil {
		t.Fatalf("FrameCapHz = %v (fraction %.3f), want nil - this trace has natural two-sided scatter, not a floor",
			*m.FrameCapHz, m.FrameCapFraction)
	}
}

// TestHardCapAt120HzIsDetected proves the detector is not secretly
// hardcoded to 60 - the plan explicitly calls this out as the thing a list
// of {60,75,90,120,144,...} would only pass by luck. 120Hz is not the value
// used anywhere else in this file's tests or in the real fixtures.
func TestHardCapAt120HzIsDetected(t *testing.T) {
	rng := rand.New(rand.NewSource(2))
	tr := capture.Trace{Source: "test"}
	tm := 0.0
	for i := 0; i < 2000; i++ {
		var ft float64
		switch i % 100 {
		case 92, 93, 94: // ~3%: a menu/loading moment faster than the cap
			ft = 5 + rng.Float64()*2
		case 95, 96, 97, 98, 99: // ~5%: a hitch slower than the cap
			ft = 9 + rng.Float64()*11
		default: // ~92%: pinned to the 120Hz interval with tiny scheduling jitter
			ft = 8.3333 + (rng.Float64()-0.5)*0.1
		}
		tr.Frames = append(tr.Frames, capture.Frame{TimeMs: tm, FrametimeMs: ft})
		tm += ft
	}

	m := Compute(tr)
	if m.FrameCapHz == nil {
		t.Fatal("FrameCapHz = nil, want ~120 - this trace is 92% pinned to the 120Hz interval")
	}
	if *m.FrameCapHz < 119 || *m.FrameCapHz > 121 {
		t.Errorf("FrameCapHz = %v, want ~120", *m.FrameCapHz)
	}
	if m.FrameCapFraction < 0.8 {
		t.Errorf("FrameCapFraction = %v, want >= 0.8 (92%% of frames were pinned)", m.FrameCapFraction)
	}
}

// TestEmptyAndTinyTracesProduceNoCapAndNoPanic covers plan A2's edge-case
// requirement directly: an empty trace, and a trace of only a few frames,
// must never panic and must never report a cap - there is not enough data
// to support the claim.
func TestEmptyAndTinyTracesProduceNoCapAndNoPanic(t *testing.T) {
	t.Run("empty", func(t *testing.T) {
		m := Compute(capture.Trace{})
		if m.FrameCapHz != nil {
			t.Errorf("FrameCapHz = %v, want nil for an empty trace", *m.FrameCapHz)
		}
	})

	t.Run("few frames", func(t *testing.T) {
		tr := capture.Trace{Source: "test"}
		tm := 0.0
		for i := 0; i < 5; i++ {
			tr.Frames = append(tr.Frames, capture.Frame{TimeMs: tm, FrametimeMs: 16.6667})
			tm += 16.6667
		}
		m := Compute(tr)
		if m.FrameCapHz != nil {
			t.Errorf("FrameCapHz = %v, want nil - 5 frames is not enough data to claim a cap", *m.FrameCapHz)
		}
	})
}

// TestFrameCapWarningFormatsOnlyWhenCapped covers the operator-facing line
// that rigbench run/import print (plan A2, "surface it in run and import
// output"): no line at all when uncapped, a non-empty line naming both the
// Hz and the fraction when capped.
func TestFrameCapWarningFormatsOnlyWhenCapped(t *testing.T) {
	uncapped := Metrics{}
	if _, ok := uncapped.FrameCapWarning(); ok {
		t.Error("FrameCapWarning ok=true for a Metrics with no FrameCapHz")
	}

	hz := 60.0
	capped := Metrics{FrameCapHz: &hz, FrameCapFraction: 0.886}
	line, ok := capped.FrameCapWarning()
	if !ok {
		t.Fatal("FrameCapWarning ok=false for a capped Metrics")
	}
	if line == "" {
		t.Error("FrameCapWarning line is empty for a capped Metrics")
	}
}

// TestDetectAggregateCapAllScenesOnOneInterval tests that detectAggregateCap
// recognises when all aggregate scenes (per-scene averages) sit on the same
// frametime, indicating a cap.
func TestDetectAggregateCapAllScenesOnOneInterval(t *testing.T) {
	hz, frac := detectAggregateCap([]float64{16.67, 16.67, 16.67, 16.67, 16.67})
	if hz == nil || math.Abs(*hz-59.99) > 0.05 || frac != 1 {
		t.Fatalf("want ~60 Hz cap, got %v %v", hz, frac)
	}
	hz, _ = detectAggregateCap([]float64{8.33, 8.34, 8.33, 8.33})
	if hz == nil || math.Abs(*hz-120) > 0.2 {
		t.Fatalf("want ~120 Hz cap, got %v", hz)
	}
}

// TestDetectAggregateCapIgnoresARealSpread tests that detectAggregateCap
// correctly rejects a real, uncapped spread like the Steam Machine's Probe 2
// (137, 122, 148, ... fps, which is 7.29, 8.16, 6.75, ... ms).
func TestDetectAggregateCapIgnoresARealSpread(t *testing.T) {
	if hz, _ := detectAggregateCap([]float64{7.29, 8.16, 6.75, 7.4, 7.9}); hz != nil {
		t.Fatalf("flagged an uncapped spread as capped: %v", *hz)
	}
}

// TestDetectAggregateCapNeedsThreeScenes tests that detectAggregateCap
// requires at least 3 scenes to call a cap - fewer is not enough data.
func TestDetectAggregateCapNeedsThreeScenes(t *testing.T) {
	if hz, _ := detectAggregateCap([]float64{16.67, 16.67}); hz != nil {
		t.Fatal("two scenes are not enough to call a cap")
	}
}

// TestDetectAggregateCapBorderline tests the 0.5% threshold: within 0.5% is
// capped, beyond 0.5% is not.
func TestDetectAggregateCapBorderline(t *testing.T) {
	// 0.4% from the mean: capped
	if hz, _ := detectAggregateCap([]float64{16.60, 16.67, 16.73}); hz == nil {
		t.Fatal("within 0.5% should be capped")
	}
	// 0.8%: not capped
	if hz, _ := detectAggregateCap([]float64{16.50, 16.67, 16.84}); hz != nil {
		t.Fatal("beyond 0.5% should not be capped")
	}
}
