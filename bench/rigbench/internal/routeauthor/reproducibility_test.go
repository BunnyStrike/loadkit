package routeauthor

import "testing"

func TestCalibrateNoRuns(t *testing.T) {
	th, proven, _ := Calibrate(nil, 1.5)
	if proven || th != DefaultUnprovenThreshold {
		t.Fatalf("no runs: th=%v proven=%v, want default/false", th, proven)
	}
}

func TestCalibrateAbsentMarksUnproven(t *testing.T) {
	th, proven, reason := Calibrate([]RerunResult{{Present: true, Diff: 0.01}, {Present: false}}, 1.5)
	if proven {
		t.Fatalf("a missing checkpoint must mark unproven; th=%v reason=%q", th, reason)
	}
	if th != DefaultUnprovenThreshold {
		t.Errorf("th = %v, want default", th)
	}
}

func TestCalibrateProvenSetsThresholdAboveMaxDiff(t *testing.T) {
	th, proven, _ := Calibrate([]RerunResult{{Present: true, Diff: 0.02}, {Present: true, Diff: 0.03}}, 1.5)
	if !proven {
		t.Fatal("all present -> proven")
	}
	if th < 0.03 {
		t.Errorf("threshold %v must exceed the worst observed diff 0.03", th)
	}
	if th != 0.045 {
		t.Errorf("threshold = %v, want 0.03*1.5 = 0.045", th)
	}
}

func TestCalibrateZeroDiffStillUsable(t *testing.T) {
	th, proven, _ := Calibrate([]RerunResult{{Present: true, Diff: 0}}, 1.5)
	if !proven || th <= 0 {
		t.Fatalf("zero-diff proven run must yield a positive threshold; th=%v proven=%v", th, proven)
	}
}
