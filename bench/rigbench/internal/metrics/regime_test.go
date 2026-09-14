package metrics

import (
	"math/rand"
	"testing"

	"github.com/bunnystrike/rigbench/internal/capture"
)

// TestRealFixturesMultiRegimeClassification is the headline acceptance test
// from plan A3 (docs/superpowers/plans/2026-07-22-rigbench-p1.md): the real
// desktop-mode Control capture (menu + gameplay + a capped cutscene,
// FINDINGS.md) must be flagged multi-regime, while the game-mode capture of
// the SAME title on the SAME box - which is a frame cap, not a mix of
// workloads - must not, and the two steady-state vkcube captures must not
// either. The desktop/game-mode pair is the important discriminator: both
// have a secondary cluster near 33ms, and only the harmonic-of-the-cap
// exclusion (regime.go) tells them apart.
func TestRealFixturesMultiRegimeClassification(t *testing.T) {
	cases := []struct {
		name      string
		path      string
		wantMulti bool
	}{
		{
			name:      "desktop mode - MULTI-REGIME (FINDINGS.md: menu + gameplay + a ~33.3ms cutscene cap)",
			path:      "../../testdata/mangohud-game/steamos-navi33-control-dx12-1.csv",
			wantMulti: true,
		},
		{
			name:      "game mode - NOT multi-regime (it is a 60Hz cap; its ~33ms cluster is vsync-doubling of that SAME cap, not a second workload)",
			path:      "../../testdata/mangohud-game/steamos-navi33-control-dx12-gamemode-1.csv",
			wantMulti: false,
		},
		{
			name:      "vkcube-1 - NOT multi-regime (one steady ~144fps mode)",
			path:      "../../testdata/mangohud/steamos-navi33-vkcube-1.csv",
			wantMulti: false,
		},
		{
			name:      "vkcube-2 - NOT multi-regime",
			path:      "../../testdata/mangohud/steamos-navi33-vkcube-2.csv",
			wantMulti: false,
		},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			tr := loadFixture(t, c.path)
			m := Compute(tr)

			if m.MultiRegime != c.wantMulti {
				t.Errorf("MultiRegime = %v, want %v (regime_count=%d, modes=%+v) - %s",
					m.MultiRegime, c.wantMulti, m.RegimeCount, m.RegimeModes, c.name)
			}
			if m.MultiRegime && m.RegimeCount < 2 {
				t.Errorf("MultiRegime=true but RegimeCount=%d, want >=2", m.RegimeCount)
			}
			if !m.MultiRegime && len(m.RegimeModes) != 0 && m.RegimeCount >= 2 {
				t.Errorf("MultiRegime=false but RegimeCount=%d (modes=%+v) - these must agree", m.RegimeCount, m.RegimeModes)
			}
		})
	}

	// The discriminator, made explicit: same title, same box, both have a
	// real cluster near 33ms - only one of the two is genuinely a second
	// workload.
	desktop := Compute(loadFixture(t, "../../testdata/mangohud-game/steamos-navi33-control-dx12-1.csv"))
	gamemode := Compute(loadFixture(t, "../../testdata/mangohud-game/steamos-navi33-control-dx12-gamemode-1.csv"))
	if !desktop.MultiRegime || gamemode.MultiRegime {
		t.Fatalf("desktop/game-mode discrimination failed: desktop.MultiRegime=%v (want true), gamemode.MultiRegime=%v (want false)",
			desktop.MultiRegime, gamemode.MultiRegime)
	}
	if gamemode.FrameCapHz == nil {
		t.Fatal("gamemode.FrameCapHz = nil, want a detected cap - the harmonic exclusion this test depends on requires one")
	}
}

// TestCleanUnimodalTraceIsNotMultiRegime is the synthetic single-workload
// baseline: ordinary two-sided jitter around one value, no separated bands.
func TestCleanUnimodalTraceIsNotMultiRegime(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	tr := capture.Trace{Source: "test"}
	tm := 0.0
	for i := 0; i < 3000; i++ {
		ft := 10.0 + rng.NormFloat64()*0.8
		if ft < 0.5 {
			ft = 0.5
		}
		tr.Frames = append(tr.Frames, capture.Frame{TimeMs: tm, FrametimeMs: ft})
		tm += ft
	}

	m := Compute(tr)
	if m.MultiRegime {
		t.Fatalf("MultiRegime = true, want false - one coherent workload (regime_count=%d, modes=%+v)",
			m.RegimeCount, m.RegimeModes)
	}
}

// TestTwoSeparatedModesIsMultiRegime is the synthetic positive case: two
// cleanly separated, substantial clusters (not near any integer ratio of
// each other, so this cannot accidentally trip the cap-harmonic exclusion -
// there is no detected cap here at all).
func TestTwoSeparatedModesIsMultiRegime(t *testing.T) {
	rng := rand.New(rand.NewSource(2))
	tr := capture.Trace{Source: "test"}
	tm := 0.0
	for i := 0; i < 2000; i++ {
		var ft float64
		if i%2 == 0 {
			ft = 6.0 + rng.NormFloat64()*0.3 // ~167fps mode
		} else {
			ft = 21.0 + rng.NormFloat64()*0.5 // ~48fps mode
		}
		tr.Frames = append(tr.Frames, capture.Frame{TimeMs: tm, FrametimeMs: ft})
		tm += ft
	}

	m := Compute(tr)
	if !m.MultiRegime {
		t.Fatalf("MultiRegime = false, want true - two well-separated 50/50 modes (regime_count=%d)", m.RegimeCount)
	}
	if m.RegimeCount != 2 {
		t.Errorf("RegimeCount = %d, want 2", m.RegimeCount)
	}
	if len(m.RegimeModes) != 2 {
		t.Fatalf("len(RegimeModes) = %d, want 2", len(m.RegimeModes))
	}
	for _, mode := range m.RegimeModes {
		if mode.SharePct < 40 || mode.SharePct > 60 {
			t.Errorf("mode %+v share out of expected ~50%% range", mode)
		}
	}
}

// TestFewOutliersOnOneBigModeIsNotMultiRegime is the plan's explicit
// false-positive guard: one coherent workload plus a handful of stray
// frames must not be reported as multiple regimes.
func TestFewOutliersOnOneBigModeIsNotMultiRegime(t *testing.T) {
	rng := rand.New(rand.NewSource(3))
	tr := capture.Trace{Source: "test"}
	tm := 0.0
	for i := 0; i < 2000; i++ {
		ft := 12.0 + rng.NormFloat64()*0.5
		tr.Frames = append(tr.Frames, capture.Frame{TimeMs: tm, FrametimeMs: ft})
		tm += ft
	}
	// Three stray hitches, nowhere near 5% of 2003 frames.
	for _, ft := range []float64{180.0, 210.0, 250.0} {
		tr.Frames = append(tr.Frames, capture.Frame{TimeMs: tm, FrametimeMs: ft})
		tm += ft
	}

	m := Compute(tr)
	if m.MultiRegime {
		t.Fatalf("MultiRegime = true, want false - 3 stray frames out of 2003 must not count as a regime (regime_count=%d, modes=%+v)",
			m.RegimeCount, m.RegimeModes)
	}
}

// TestEmptyAndTinyTracesProduceNoMultiRegimeAndNoPanic covers plan A3's
// edge-case requirement directly, mirroring framecap.go's equivalent test.
func TestEmptyAndTinyTracesProduceNoMultiRegimeAndNoPanic(t *testing.T) {
	t.Run("empty", func(t *testing.T) {
		m := Compute(capture.Trace{})
		if m.MultiRegime {
			t.Error("MultiRegime = true, want false for an empty trace")
		}
		if m.RegimeCount != 0 {
			t.Errorf("RegimeCount = %d, want 0 for an empty trace", m.RegimeCount)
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
		if m.MultiRegime {
			t.Error("MultiRegime = true, want false - 5 frames is not enough data to claim a regime split")
		}
	})
}

// TestMultiRegimeWarningFormatsOnlyWhenMulti covers the operator-facing
// line rigbench run/import print (plan A3, "surface it in run and import
// output as a WARNING"): no line when unimodal, a non-empty line naming the
// regime count when multi-regime.
func TestMultiRegimeWarningFormatsOnlyWhenMulti(t *testing.T) {
	single := Metrics{}
	if _, ok := single.MultiRegimeWarning(); ok {
		t.Error("MultiRegimeWarning ok=true for a Metrics with MultiRegime=false")
	}

	multi := Metrics{MultiRegime: true, RegimeCount: 3}
	line, ok := multi.MultiRegimeWarning()
	if !ok {
		t.Fatal("MultiRegimeWarning ok=false for a multi-regime Metrics")
	}
	if line == "" {
		t.Error("MultiRegimeWarning line is empty for a multi-regime Metrics")
	}
}
