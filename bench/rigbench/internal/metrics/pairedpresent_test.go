package metrics

import "testing"

// pairedFrametimes builds a trace where every real frame of slowMs is followed
// by a phantom present of fastMs - the shape The Witcher 3's DX12/VKD3D path
// emits (two presents per displayed frame).
func pairedFrametimes(n int, slowMs, fastMs float64) []float64 {
	out := make([]float64, 0, n*2)
	for i := 0; i < n; i++ {
		out = append(out, slowMs, fastMs)
	}
	return out
}

func flatFrametimes(n int, ms float64) []float64 {
	out := make([]float64, n)
	for i := range out {
		out[i] = ms
	}
	return out
}

// TestDetectPairedPresentsFlagsAlternation is the case this detector exists
// for. W3 emits ~32.6ms then ~0.6ms, repeatedly: the wall-clock is right but
// the frame COUNT is doubled, so FPSAvg (1000/mean frametime) reports roughly
// twice the displayed rate. Measured on real captures at 14.4% (DX12) and
// 49.1% (DX11) fast-fraction, both at 100% alternation.
func TestDetectPairedPresentsFlagsAlternation(t *testing.T) {
	ft := pairedFrametimes(500, 32.6, 0.6)
	frac, alt, paired := detectPairedPresents(ft)
	if !paired {
		t.Errorf("paired=false, want true (fraction=%.3f alternation=%.3f)", frac, alt)
	}
	if alt < 0.9 {
		t.Errorf("alternation = %.3f, want >= 0.9 for a perfectly alternating trace", alt)
	}
}

// TestDetectPairedPresentsIgnoresSteadyFastTrace protects vkcube, which runs a
// trivial scene at a rock-steady ~144fps (6.94ms). A detector keyed on an
// ABSOLUTE millisecond cutoff would call every one of those frames "too fast";
// keying on the trace's own median must not.
func TestDetectPairedPresentsIgnoresSteadyFastTrace(t *testing.T) {
	ft := flatFrametimes(1000, 6.94)
	frac, _, paired := detectPairedPresents(ft)
	if paired {
		t.Errorf("paired=true for a steady 144fps trace, want false (fraction=%.3f)", frac)
	}
}

// TestDetectPairedPresentsIgnoresOccasionalFastFrames covers the real
// control-endgame captures, which carry 0.2-2.1% genuinely fast frames from
// ordinary scene variance. Those must never trip the detector.
func TestDetectPairedPresentsIgnoresOccasionalFastFrames(t *testing.T) {
	ft := flatFrametimes(1000, 16.67)
	for i := 0; i < 20; i++ { // 2% fast frames, scattered
		ft[i*47] = 4.0
	}
	frac, _, paired := detectPairedPresents(ft)
	if paired {
		t.Errorf("paired=true for 2%% scattered fast frames, want false (fraction=%.3f)", frac)
	}
}

// TestDetectPairedPresentsRequiresAlternationNotJustFastFrames is the second
// gate, and it guards a real shape: a capture spanning two regimes (a fast
// menu section then slow gameplay) has a LARGE fast fraction but those frames
// are contiguous, not interleaved. Flagging that as paired presents would
// discard a legitimate result, so the fast frames must actually alternate with
// slow ones before anything is reported.
func TestDetectPairedPresentsRequiresAlternationNotJustFastFrames(t *testing.T) {
	ft := append(flatFrametimes(400, 4.0), flatFrametimes(600, 33.0)...) // 40% fast, contiguous
	frac, alt, paired := detectPairedPresents(ft)
	if paired {
		t.Errorf("paired=true for two contiguous regimes, want false (fraction=%.3f alternation=%.3f)", frac, alt)
	}
}

// TestDetectPairedPresentsEmptyAndTiny: a trace with too few frames has no
// meaningful alternation to measure and must never be flagged.
func TestDetectPairedPresentsEmptyAndTiny(t *testing.T) {
	for _, ft := range [][]float64{nil, {16.7}, {16.7, 0.5}} {
		if _, _, paired := detectPairedPresents(ft); paired {
			t.Errorf("paired=true for a %d-frame trace, want false", len(ft))
		}
	}
}

// TestPairedPresentRealFixturesClassifyCorrectly is the real-data guard,
// mirroring framecap's. Every fixture here is a genuine capture off Device A.
//
// The load-bearing case is control-dx12-1 (desktop mode). It carries a 41.3%
// fast-fraction - HIGHER than the W3 DX12 capture that IS paired - and is
// held out solely by the alternation gate (2.8%), because its fast frames are
// contiguous scene variance rather than phantoms interleaved with real
// frames. If someone ever "simplifies" this detector down to a fast-fraction
// threshold, this fixture is what turns red, and a legitimate published
// capture is what would otherwise have been thrown away.
func TestPairedPresentRealFixturesClassifyCorrectly(t *testing.T) {
	cases := []struct {
		name       string
		path       string
		wantPaired bool
	}{
		{
			name:       "witcher3 DX11 - PAIRED (two presents per displayed frame; 50% fast, 100% alternation)",
			path:       "../../testdata/mangohud-game/steamos-navi33-witcher3-dx11-paired-1.csv",
			wantPaired: true,
		},
		{
			name:       "control desktop mode - NOT paired (41.3% fast but only 2.8% alternation - contiguous, not interleaved)",
			path:       "../../testdata/mangohud-game/steamos-navi33-control-dx12-1.csv",
			wantPaired: false,
		},
		{
			name:       "control game mode - NOT paired (60Hz capped, but one present per frame)",
			path:       "../../testdata/mangohud-game/steamos-navi33-control-dx12-gamemode-1.csv",
			wantPaired: false,
		},
		{
			name:       "vkcube-1 - NOT paired (steady ~144fps; an absolute ms cutoff would wrongly condemn every frame)",
			path:       "../../testdata/mangohud/steamos-navi33-vkcube-1.csv",
			wantPaired: false,
		},
		{
			name:       "vkcube-2 - NOT paired",
			path:       "../../testdata/mangohud/steamos-navi33-vkcube-2.csv",
			wantPaired: false,
		},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			m := Compute(loadFixture(t, c.path))
			if m.PairedPresents != c.wantPaired {
				t.Errorf("PairedPresents = %v, want %v (fraction=%.3f alternation=%.3f)",
					m.PairedPresents, c.wantPaired, m.PairedPresentFraction, m.PairedPresentAlternation)
			}
			if !c.wantPaired {
				if m.PairedPresentFraction != 0 || m.PairedPresentAlternation != 0 {
					t.Errorf("fraction=%v alternation=%v, want both 0 when not paired",
						m.PairedPresentFraction, m.PairedPresentAlternation)
				}
			}
		})
	}
}

// TestPairedPresentIsNotConfusedWithAFrameCap: the W3 fixture must be flagged
// as paired WITHOUT being mistaken for a frame cap, and the capped Control
// fixture must be flagged as capped without being called paired. The two
// detectors describe different defects and must not collapse into each other.
func TestPairedPresentIsNotConfusedWithAFrameCap(t *testing.T) {
	w3 := Compute(loadFixture(t, "../../testdata/mangohud-game/steamos-navi33-witcher3-dx11-paired-1.csv"))
	if !w3.PairedPresents {
		t.Error("witcher3 fixture: PairedPresents = false, want true")
	}

	capped := Compute(loadFixture(t, "../../testdata/mangohud-game/steamos-navi33-control-dx12-gamemode-1.csv"))
	if capped.FrameCapHz == nil {
		t.Error("control game-mode fixture: FrameCapHz = nil, want a detected cap")
	}
	if capped.PairedPresents {
		t.Error("control game-mode fixture: PairedPresents = true, want false - a cap is not a double-present")
	}
}
