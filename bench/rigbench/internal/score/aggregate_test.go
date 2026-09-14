package score

import (
	"strings"
	"testing"

	"github.com/bunnystrike/rigbench/internal/quarantine"
	"github.com/bunnystrike/rigbench/internal/store"
)

func rowWith(hash string, fps float64, primed, warmed bool) store.Row {
	var r store.Row
	r.Manifest.BundleHash = hash
	r.Manifest.Workload = "alien-isolation"
	r.Manifest.Primed = primed
	r.Manifest.CacheWarmed = warmed
	r.Metrics.FPSAvg = fps
	return r
}

// Regression test for the hole found on hardware 2026-08-07: a single pass
// scored valid:true with spread_pct:0 - a flawless-looking consistency figure
// derived from one sample. It must never come back.
func TestSinglePassIsNeverValid(t *testing.T) {
	a := Aggregate_([]store.Row{rowWith("aa", 87.5, true, true)}, Options{MaxSpreadPct: 5})
	if a.Valid {
		t.Error("a one-pass aggregate must never be valid")
	}
	if !strings.Contains(a.InvalidReason, "1 of 2 minimum passes") {
		t.Errorf("InvalidReason = %q, want it to name the 2-pass floor", a.InvalidReason)
	}
}

func TestTwoPassesClearTheFloorWithNoPlanRequirement(t *testing.T) {
	a := Aggregate_([]store.Row{
		rowWith("aa", 87.5, true, true),
		rowWith("bb", 87.6, true, true),
	}, Options{MaxSpreadPct: 5})
	if !a.Valid {
		t.Errorf("want valid, got invalid: %s", a.InvalidReason)
	}
}

func TestBelowPlanRequiredPassesIsInvalid(t *testing.T) {
	a := Aggregate_([]store.Row{
		rowWith("aa", 87.5, true, true),
		rowWith("bb", 87.6, true, true),
	}, Options{MaxSpreadPct: 5, RequiredPasses: 3})
	if a.Valid {
		t.Error("2 passes must not satisfy a 3-pass plan")
	}
	if a.InvalidReason != "2 of 3 required passes" {
		t.Errorf("InvalidReason = %q", a.InvalidReason)
	}
}

func TestQuarantinedPassIsExcludedAndReported(t *testing.T) {
	q := quarantine.NewForTest(map[string]quarantine.Entry{
		"bb": {Hash: "bb", Reason: "box collision", Source: "local"},
	})
	a := Aggregate_([]store.Row{
		rowWith("aa", 87.5, true, true),
		rowWith("bb", 12.0, true, true),
		rowWith("cc", 87.6, true, true),
	}, Options{MaxSpreadPct: 5, RequiredPasses: 3, Quarantine: q})

	if len(a.Excluded) != 1 || a.Excluded[0].BundleHash != "bb" {
		t.Fatalf("Excluded = %+v, want one entry for bb", a.Excluded)
	}
	if a.Excluded[0].Reason != "box collision" || a.Excluded[0].Source != "local" {
		t.Errorf("Excluded[0] = %+v, want the entry's reason and source carried through", a.Excluded[0])
	}
	for _, h := range a.BundleHashes {
		if h == "bb" {
			t.Error("a quarantined hash must not appear in BundleHashes - only passes that actually contributed")
		}
	}
	if a.NPasses != 2 {
		t.Errorf("NPasses = %d, want 2 (the contributing passes)", a.NPasses)
	}
	// 2 contributing passes against a 3-pass plan: invalid, and the reason
	// must say quarantine caused it.
	if a.InvalidReason != "2 of 3 required passes (1 excluded by quarantine)" {
		t.Errorf("InvalidReason = %q", a.InvalidReason)
	}
}

func TestAllPassesQuarantined(t *testing.T) {
	q := quarantine.NewForTest(map[string]quarantine.Entry{
		"aa": {Hash: "aa", Reason: "r", Source: "local"},
		"bb": {Hash: "bb", Reason: "r", Source: "local"},
	})
	a := Aggregate_([]store.Row{
		rowWith("aa", 87.5, true, true),
		rowWith("bb", 87.6, true, true),
	}, Options{MaxSpreadPct: 5, Quarantine: q})
	if a.Valid {
		t.Error("an aggregate with no contributing passes must not be valid")
	}
	if a.InvalidReason != "no passes (all 2 excluded by quarantine)" {
		t.Errorf("InvalidReason = %q", a.InvalidReason)
	}
	if len(a.Excluded) != 2 {
		t.Errorf("Excluded = %+v, want both", a.Excluded)
	}
}

func TestZeroQuarantineSetExcludesNothing(t *testing.T) {
	a := Aggregate_([]store.Row{
		rowWith("aa", 87.5, true, true),
		rowWith("bb", 87.6, true, true),
	}, Options{MaxSpreadPct: 5})
	if len(a.Excluded) != 0 {
		t.Errorf("Excluded = %+v, want empty with a zero Set", a.Excluded)
	}
	if a.NPasses != 2 {
		t.Errorf("NPasses = %d, want 2", a.NPasses)
	}
}

// The structural shortfall is reported ahead of a per-pass gate, because
// "you are missing passes" is the more actionable diagnostic when both hold.
func TestPassCountGateReportsBeforePerPassGate(t *testing.T) {
	a := Aggregate_([]store.Row{rowWith("aa", 87.5, true, false)}, Options{MaxSpreadPct: 5})
	if !strings.Contains(a.InvalidReason, "minimum passes") {
		t.Errorf("InvalidReason = %q, want the pass-count gate to win over cache_warmed", a.InvalidReason)
	}
}
