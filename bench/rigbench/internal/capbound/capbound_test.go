package capbound

import "testing"

func hz(v float64) *float64 { return &v }

func TestClassifyCapBoundFlatAtSixtyWithDetectedCap(t *testing.T) {
	// fps pinned at 60 (detected hard cap), gpu_load has headroom (70%),
	// perturbation doesn't move fps -> cap_bound.
	base := Sample{FPSAvg: 60.0, FPS1PctLow: 59.5, GPULoadMean: 70, GPULoadMax: 78, FrameCapHz: hz(60), Frames: 480}
	perturbed := &Sample{FPSAvg: 60.0, FPS1PctLow: 59.4, GPULoadMean: 72}
	v := Classify(base, perturbed, DefaultConfig(60))
	if v.Class != ClassCapBound {
		t.Fatalf("got %s (%v), want cap_bound", v.Class, v.Reasons)
	}
	if v.Confidence < 0.8 {
		t.Errorf("confidence %.2f: detected cap + gpu headroom should be >= 0.8", v.Confidence)
	}
}

func TestClassifyGPUBoundPerturbationDrops(t *testing.T) {
	// gpu_load pegged (98%), fps not at a round cap, and a heavier pan drops fps -> gpu_bound.
	base := Sample{FPSAvg: 47.3, FPS1PctLow: 41.0, GPULoadMean: 98, GPULoadMax: 100, FrameCapHz: nil, Frames: 470}
	perturbed := &Sample{FPSAvg: 41.1, FPS1PctLow: 36.0, GPULoadMean: 99}
	v := Classify(base, perturbed, DefaultConfig(60))
	if v.Class != ClassGPUBound {
		t.Fatalf("got %s (%v), want gpu_bound", v.Class, v.Reasons)
	}
	if v.Confidence < 0.85 {
		t.Errorf("confidence %.2f: perturbation drop should be high-confidence", v.Confidence)
	}
}

func TestClassifyCapBoundViaConfigVSyncEvenWithoutDetectedCap(t *testing.T) {
	// fps flat at 60, no detected hard cap, but the config says VSync ON and perturbation is flat.
	base := Sample{FPSAvg: 60.1, FPS1PctLow: 59.0, GPULoadMean: 88, FrameCapHz: nil, Frames: 480}
	perturbed := &Sample{FPSAvg: 60.0, GPULoadMean: 90}
	cfg := DefaultConfig(60)
	cfg.ConfigVSync = true
	v := Classify(base, perturbed, cfg)
	if v.Class != ClassCapBound {
		t.Fatalf("got %s (%v), want cap_bound (config VSync)", v.Class, v.Reasons)
	}
}

func TestClassifyGPUBoundHighLoadNotNearCap(t *testing.T) {
	// Demanding, fps 83 (not near any round cap / refresh 60), no perturbation sample -> gpu_bound.
	base := Sample{FPSAvg: 83.4, FPS1PctLow: 74.0, GPULoadMean: 96, FrameCapHz: nil, Frames: 830}
	v := Classify(base, nil, DefaultConfig(60))
	if v.Class != ClassGPUBound {
		t.Fatalf("got %s (%v), want gpu_bound", v.Class, v.Reasons)
	}
}

func TestClassifyInconclusiveNotDemanding(t *testing.T) {
	// Low gpu_load and flat at 60 with no cap signal -> we can't call it either way.
	base := Sample{FPSAvg: 60.0, FPS1PctLow: 59.0, GPULoadMean: 45, FrameCapHz: nil, Frames: 480}
	v := Classify(base, nil, DefaultConfig(60))
	if v.Class != ClassInconclusive {
		t.Fatalf("got %s (%v), want inconclusive", v.Class, v.Reasons)
	}
}

func TestClassifyGPUBoundCapPrecedenceWhenPerturbResponds(t *testing.T) {
	// Critical precedence: a genuinely GPU-bound scene that sits at a cap value
	// and has a cap signal, but responds to perturbation. The perturbation response
	// must override the cap signal and return gpu_bound, not cap_bound.
	// This locks in that !perturbResponds clause ordering in the cap_bound path.
	base := Sample{FPSAvg: 60.0, FPS1PctLow: 59.8, GPULoadMean: 99, GPULoadMax: 100, FrameCapHz: hz(60), Frames: 600}
	perturbed := &Sample{FPSAvg: 55.0, FPS1PctLow: 54.5, GPULoadMean: 99}
	v := Classify(base, perturbed, DefaultConfig(60))
	if v.Class != ClassGPUBound {
		t.Fatalf("got %s (%v), want gpu_bound (perturbation overrides cap signal)", v.Class, v.Reasons)
	}
	if v.Confidence < 0.9 {
		t.Errorf("confidence %.2f: perturbation response under demanding load should be >= 0.9", v.Confidence)
	}
}

func TestClassifyNoFPSPanicDivByZero(t *testing.T) {
	// Guard against div-by-zero: when base.FPSAvg is 0, perturbResponds short-circuits
	// and no panic occurs. Classify should return a valid Verdict with a non-empty Class.
	base := Sample{FPSAvg: 0, GPULoadMean: 50, FrameCapHz: nil, Frames: 0}
	perturbed := &Sample{FPSAvg: 0, GPULoadMean: 50}
	v := Classify(base, perturbed, DefaultConfig(60))
	if v.Class == "" {
		t.Fatalf("got empty Class, want a valid classification (no panic)")
	}
}
